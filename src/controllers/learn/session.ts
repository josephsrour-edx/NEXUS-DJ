/**
 * Learn session the UI can drive:
 *   listen() → (user moves a control) → capture → selectControl(id) →
 *   assign() → test() → save()
 * Conflicts are reported before assigning. Works for MIDI and HID captures.
 */
import type { ControlInput, ControlId, IControlRegistry, LearnCapture, MappingEntry, MidiMessage } from '../../core/types';
import { MappingEngine, type HidFieldKind } from '../mapping/engine';
import { conflictsForCandidate, type Conflict } from '../mapping/conflicts';
import { Cc14Pairer } from '../midi/cc14';
import type { ExtMappingEntry, ExtProfile } from '../mapping/types';
import type { RichLearnCapture } from './heuristics';

export interface LearnHost {
  registry: IControlRegistry;
  getProfile(id: string): ExtProfile | undefined;
  saveProfile(p: ExtProfile): Promise<void>;
  startLearn(cb: (c: LearnCapture) => void): () => void;
}

export type LearnState = 'idle' | 'listening' | 'captured' | 'assigned' | 'testing' | 'saved' | 'cancelled';

export interface SelectOptions {
  layer?: string;
  /** Overrides merged over the suggested transform. */
  transform?: MappingEntry['transform'];
  /** Add LED/value feedback to the same MIDI address (or HID field) when the control supports it. */
  feedback?: boolean;
  comment?: string;
}

let seq = 0;

export class LearnSession {
  state: LearnState = 'idle';
  capture: RichLearnCapture | null = null;
  draft: ExtMappingEntry | null = null;
  conflicts: Conflict[] = [];
  working: ExtProfile;
  private stopLearn: (() => void) | null = null;
  private onCap: ((c: RichLearnCapture) => void) | null = null;
  private testFeed: ((c: LearnCapture) => void) | null = null;

  constructor(private host: LearnHost, profileId: string) {
    const p = host.getProfile(profileId);
    if (!p) throw new Error(`Unknown profile ${profileId}`);
    this.working = JSON.parse(JSON.stringify(p));
  }

  /** Start capturing. The latest capture wins (moving another control switches the source). */
  listen(onCapture?: (c: RichLearnCapture) => void): void {
    this.onCap = onCapture ?? null;
    this.capture = null;
    this.draft = null;
    this.state = 'listening';
    this.ensureSubscribed();
  }

  private ensureSubscribed() {
    if (this.stopLearn) return;
    this.stopLearn = this.host.startLearn((c) => {
      if (this.state === 'testing') { this.testFeed?.(c); return; }
      if (this.state !== 'listening' && this.state !== 'captured') return;
      const rc = c as RichLearnCapture;
      if (!rc.suggestion.midi && !rc.suggestion.hid) return; // sysex etc.
      this.capture = rc;
      this.state = 'captured';
      this.onCap?.(rc);
    });
  }

  /** Build the draft mapping for a control id and report conflicts it would introduce. */
  selectControl(control: ControlId, opts: SelectOptions = {}): { entry: ExtMappingEntry; conflicts: Conflict[] } {
    if (!this.capture) throw new Error('Nothing captured yet');
    const s = this.capture.suggestion;
    const entry: ExtMappingEntry = {
      id: `learn.${Date.now().toString(36)}.${++seq}`,
      layer: opts.layer ?? s.layer ?? '',
      control,
      ...(s.midi ? { midi: { ...s.midi } } : {}),
      ...(s.hid ? { hid: { ...s.hid } } : {}),
      ...(s.touch ? { touch: { ...s.touch } } : {}),
    };
    const kind = this.host.registry.get(control)?.descriptor.kind;
    const t = { ...(s.transform ?? {}), ...(opts.transform ?? {}) };
    // soft takeover only makes sense for absolute targets; encoders on buttons etc. keep their encoder
    if (kind && kind !== 'absolute') delete t.softTakeover;
    if (Object.keys(t).length) entry.transform = t;
    if (opts.comment) entry.comment = opts.comment;
    if (opts.feedback) {
      const ledKinds = ['toggle', 'momentary', 'trigger'];
      if (entry.midi && entry.midi.type !== 'program') {
        entry.feedback = { midi: { ...entry.midi }, onValue: 127, offValue: 0, kind: kind && ledKinds.includes(kind) ? 'led' : 'value' };
      } else if (entry.hid) {
        entry.hidFeedback = { field: entry.hid.field, kind: kind && ledKinds.includes(kind) ? 'led' : 'value' };
      }
    }
    this.draft = entry;
    this.conflicts = conflictsForCandidate(this.working as never, entry);
    return { entry, conflicts: this.conflicts };
  }

  /** Add the draft to the working profile. `replaceConflicting` removes entries it would clash with. */
  assign(opts: { replaceConflicting?: boolean } = {}): ExtMappingEntry {
    if (!this.draft) throw new Error('No draft: call selectControl first');
    const d = this.draft;
    if (opts.replaceConflicting) {
      const drop = new Set(this.conflicts.filter((c) => c.severity === 'error').flatMap((c) => c.entryIds).filter((id) => id !== d.id));
      this.working.mappings = this.working.mappings.filter((m) => !drop.has(m.id));
    }
    this.working.mappings = [...this.working.mappings.filter((m) => m.id !== d.id), d];
    this.state = 'assigned';
    return d;
  }

  /**
   * Test the working profile: further captures are run through a mapping
   * engine; each resulting ControlInput is reported. With `live`, inputs are
   * also dispatched to the real controls.
   */
  test(onInput: (control: ControlId, input: ControlInput) => void, opts: { live?: boolean } = {}): () => void {
    const reg = this.host.registry;
    const proxy: IControlRegistry = {
      register: () => () => undefined,
      get: (id) => reg.get(id),
      list: () => reg.list(),
      dispatch: (id, input) => { onInput(id, input); return opts.live ? reg.dispatch(id, input) : !!reg.get(id); },
      watch: () => () => undefined,
      notify: () => undefined,
    };
    const engine = new MappingEngine(proxy, this.working, 'learn-test', {});
    const pairer = new Cc14Pairer((m) => engine.handleMidi(m));
    for (const e of this.working.mappings) if (e.midi?.type === 'cc14') pairer.addPair(e.midi.channel, e.midi.number, e.midi.lsbNumber);
    const kindOf = (c: RichLearnCapture): HidFieldKind => (c.analysis.kind === 'button' ? 'button' : c.analysis.kind === 'jog' ? 'jog' : c.analysis.kind === 'encoder' ? 'relative' : 'absolute');
    this.testFeed = (c) => {
      if (c.message) pairer.push(c.message as MidiMessage);
      else if (c.hidField) engine.handleHid({ [c.hidField.field]: c.hidField.value }, { [c.hidField.field]: kindOf(c as RichLearnCapture) });
    };
    this.state = 'testing';
    this.ensureSubscribed();
    return () => { this.testFeed = null; pairer.dispose(); engine.dispose(); if (this.state === 'testing') this.state = 'assigned'; };
  }

  async save(): Promise<ExtProfile> {
    await this.host.saveProfile(this.working);
    this.state = 'saved';
    this.close();
    return this.working;
  }

  cancel(): void { this.state = 'cancelled'; this.close(); }

  private close() { this.stopLearn?.(); this.stopLearn = null; this.testFeed = null; }
}
