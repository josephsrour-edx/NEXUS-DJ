// STATUS: written against contracts before integration. Expected BLOCKED until window.__nexus exists.
// ALL TESTS HERE ARE "TESTED IN SIMULATION": a fake Web MIDI implementation (lib/inpage/fake-midi.mjs)
// replaces navigator.requestMIDIAccess. They prove the app's MIDI pipeline, not compatibility with any real device.
import { describe, it, expect, beforeAll } from '../lib/runner.mjs';
import { neutral, loadDecks } from '../lib/spec-utils.mjs';

const DEV = 'QA Sim Controller';
const PROFILE_ID = 'qa-sim-profile';

/** In-page: learn one message and build a profile mapping it to `control`. */
const learnAndBind = (s, bytes, control, feedback) => s.eval(async ([DEV, PROFILE_ID, bytes, control, feedback]) => {
  const q = window.__qa; const cm = window.__nexus.controllers;
  let cap = null; const stop = cm.startLearn((c) => { cap ??= c; });
  await q.sleep(50); window.__fakeMidi.send(DEV, bytes); await q.sleep(150); stop();
  if (!cap) return { error: 'learn callback not called' };
  const dev = cm.listDevices().find((d) => d.name === DEV && (d.direction === 'input' || d.direction === 'both'));
  const old = cm.getProfile(PROFILE_ID);
  const entry = { id: 'm' + Date.now(), layer: '', ...cap.suggestion, control, ...(feedback ? { feedback } : {}) };
  if (!entry.midi && cap.message) { const t = cap.message.type; entry.midi = { type: t === 'cc' ? 'cc' : t === 'pitchbend' ? 'pitchbend' : 'note', channel: cap.message.channel, number: t === 'pitchbend' ? -1 : cap.message.number }; }
  const now = Date.now();
  const p = old ? { ...old, mappings: [...old.mappings, entry], updatedAt: now } : { id: PROFILE_ID, name: 'QA Sim (learned)', version: 1, match: { namePatterns: [`^${DEV}$`] }, transport: 'midi', modifiers: [], mappings: [entry], support: 'generic', createdAt: now, updatedAt: now };
  await cm.saveProfile(p); cm.bindProfile(dev.id, PROFILE_ID);
  return { cap: { type: cap.message?.type, channel: cap.message?.channel, number: cap.message?.number, value: cap.message?.value, suggestion: cap.suggestion }, entry, deviceId: dev.id };
}, [DEV, PROFILE_ID, bytes, control, feedback ?? null]);

const send = (s, bytes, waitMs = 120) => s.eval(async ([DEV, b, w]) => { window.__fakeMidi.send(DEV, b); await window.__qa.sleep(w); }, [DEV, bytes, waitMs]);

describe('MIDI (fake device)', () => {
  beforeAll(async (s) => {
    await s.newContext({ midi: { sysex: true, devices: [{ name: DEV }] } });
    await s.boot(); await neutral(s);
    await loadDecks(s, [null, null, 'drums_124.wav']);
  });

  it('controllers.init() finds Web MIDI and lists the simulated device (in + out)', async (s) => {
    const r = await s.eval(async (DEV) => { const cm = window.__nexus.controllers; const caps = await cm.init(); return { caps, devs: cm.listDevices().filter((d) => d.name === DEV), requests: window.__fakeMidi.accessRequests.length }; }, DEV);
    expect(r.caps.midi).toBe(true);
    expect(r.requests, 'requestMIDIAccess called').toBeGreaterThan(0);
    expect(r.devs.length, 'device listed').toBeGreaterThan(0);
    expect(r.devs.every((d) => d.connected && d.transport === 'midi')).toBe(true);
    expect(r.devs.some((d) => d.direction === 'output' || d.direction === 'both'), 'output side listed (for LEDs)').toBe(true);
  });

  it('MIDI learn: Note → deck.3.play; sending the note plays deck 3; LED feedback is sent', async (s) => {
    const fb = { midi: { type: 'note', channel: 0, number: 0x24 }, onValue: 127, offValue: 0, kind: 'led' };
    const r = await learnAndBind(s, [0x90, 0x24, 0x7f], 'deck.3.play', fb);
    expect(r.error).toBe(undefined);
    expect(r.cap.type, 'captured message type').toBe('noteon');
    expect(r.cap.number).toBe(0x24);
    await send(s, [0x80, 0x24, 0x00], 50);
    await s.eval(() => window.__fakeMidi.clearSent());
    await send(s, [0x90, 0x24, 0x7f], 50); await send(s, [0x80, 0x24, 0x00], 400);
    const st = await s.eval(() => ({ deck: window.__qa.deck(2).playState, sent: window.__fakeMidi.sent() }));
    expect(st.deck, 'deck 3 after note').toBe('playing');
    expect(st.sent.some((m) => (m.data[0] & 0xf0) === 0x90 && m.data[1] === 0x24 && m.data[2] === 127), `LED on message sent (got ${JSON.stringify(st.sent.map((m) => m.data))})`).toBe(true);
    await send(s, [0x90, 0x24, 0x7f], 50); await send(s, [0x80, 0x24, 0x00], 400);
    const st2 = await s.eval(() => ({ deck: window.__qa.deck(2).playState, sent: window.__fakeMidi.sent() }));
    expect(st2.deck, 'toggle → stopped').toBe('stopped');
    expect(st2.sent.some((m) => m.data[1] === 0x24 && (m.data[2] === 0 || (m.data[0] & 0xf0) === 0x80)), 'LED off message sent').toBe(true);
  });

  it('MIDI learn: CC button (127/0) → deck.3.play', async (s) => {
    const r = await learnAndBind(s, [0xb1, 0x10, 0x7f], 'deck.3.play');
    expect(r.cap.type).toBe('cc'); expect(r.cap.channel).toBe(1); expect(r.cap.number).toBe(0x10);
    await send(s, [0xb1, 0x10, 0x00], 50);
    const before = await s.eval(() => window.__qa.deck(2).playState);
    await send(s, [0xb1, 0x10, 0x7f], 50); await send(s, [0xb1, 0x10, 0x00], 300);
    const after = await s.eval(() => window.__qa.deck(2).playState);
    expect(after, `CC toggled deck 3 (was ${before})`).not.toBe(before);
    await s.eval(() => window.__nexus.engine.decks[2].pause());
  });

  it('absolute CC → mixer.1.fader follows 0 / 64 / 127', async (s) => {
    await learnAndBind(s, [0xb0, 0x07, 0x40], 'mixer.1.fader');
    const vals = [];
    for (const v of [0, 64, 127]) { await send(s, [0xb0, 0x07, v], 80); vals.push(await s.eval(() => window.__nexus.engine.mixer.getChannel(0).fader)); }
    expect(vals[0]).toBeCloseTo(0, 0.01); expect(vals[1]).toBeCloseTo(64 / 127, 0.01); expect(vals[2]).toBeCloseTo(1, 0.01);
  });

  it('14-bit pitch bend → deck.1.pitch (centre 0x2000 = 0, max = +1)', async (s) => {
    await loadDecks(s, ['drums_128.wav']);
    await learnAndBind(s, [0xe2, 0x00, 0x40], 'deck.1.pitch');
    await send(s, [0xe2, 0x00, 0x40]); const c = await s.eval(() => window.__qa.deck(0).pitchFader);
    await send(s, [0xe2, 0x7f, 0x7f]); const m = await s.eval(() => window.__qa.deck(0).pitchFader);
    await send(s, [0xe2, 0x00, 0x60]); const q = await s.eval(() => window.__qa.deck(0).pitchFader);
    expect(c).toBeCloseTo(0, 0.002); expect(m).toBeCloseTo(1, 0.002); expect(q).toBeCloseTo(0.5, 0.002);
  });

  it('controller hot-unplug is reported, survives, and replug restores the binding', async (s) => {
    const r1 = await s.eval(async (DEV) => {
      const cm = window.__nexus.controllers; const q = window.__qa; const events = []; const off = cm.onDevicesChanged((d) => events.push(d.filter((x) => x.name === DEV).map((x) => x.connected)));
      window.__fakeMidi.unplug(DEV); await q.sleep(400);
      const listed = cm.listDevices().filter((d) => d.name === DEV);
      try { window.__fakeMidi.send(DEV, [0x90, 0x24, 0x7f]); } catch { /* disconnected */ }
      await q.sleep(100);
      const deck = q.deck(2).playState;
      window.__fakeMidi.clearSent(); window.__fakeMidi.replug(DEV); await q.sleep(600);
      const relisted = cm.listDevices().filter((d) => d.name === DEV);
      off();
      return { events, listedConnected: listed.map((d) => d.connected), deck, relisted: relisted.map((d) => ({ connected: d.connected, profileId: d.profileId })), sentAfterReplug: window.__fakeMidi.sent().length };
    }, DEV);
    expect(r1.events.length, 'onDevicesChanged fired').toBeGreaterThan(0);
    expect(r1.listedConnected.every((c) => c === false), 'device shown as disconnected').toBe(true);
    expect(r1.deck, 'messages from an unplugged device are ignored').toBe('stopped');
    expect(r1.relisted.length > 0 && r1.relisted.every((d) => d.connected)).toBe(true);
    expect(r1.relisted.some((d) => d.profileId === PROFILE_ID), 'profile re-bound automatically after replug').toBe(true);
    s.note(`messages sent to the device right after replug (init/LED resync): ${r1.sentAfterReplug}`);
    await send(s, [0x90, 0x24, 0x7f], 50); await send(s, [0x80, 0x24, 0x00], 300);
    expect(await s.eval(() => window.__qa.deck(2).playState), 'mapping works after replug').toBe('playing');
    await s.eval(() => window.__nexus.engine.decks[2].pause());
  });

  it('LED state is resent after replug (deck 3 playing → LED on)', async (s) => {
    const r = await s.eval(async (DEV) => { const q = window.__qa; window.__nexus.engine.decks[2].play(); await q.sleep(300); window.__fakeMidi.unplug(DEV); await q.sleep(200); window.__fakeMidi.clearSent(); window.__fakeMidi.replug(DEV); await q.sleep(800); window.__nexus.engine.decks[2].pause(); return window.__fakeMidi.sent(DEV).map((m) => m.data); }, DEV);
    expect(r.some((d) => d[1] === 0x24 && d[2] === 127), `LED resync messages: ${JSON.stringify(r)}`).toBe(true);
  });

  it('profile export → import round-trip; conflicts detected', async (s) => {
    const r = await s.eval(async (PID) => {
      // exportProfile() returns a versioned envelope { format, schemaVersion, exportedAt, profile } (src/controllers/profiles/schema.ts);
      // the IControllerManager contract only promises a JSON string, so the spec unwraps the envelope instead of assuming a bare profile.
      const cm = window.__nexus.controllers; const json = cm.exportProfile(PID); const env = JSON.parse(json); const p = env.profile ?? env;
      const imported = await cm.importProfile(JSON.stringify(env.profile ? { ...env, profile: { ...p, id: 'qa-imported', name: 'QA imported' } } : { ...p, id: 'qa-imported', name: 'QA imported' }));
      const dup = { ...p, id: 'qa-conflict', name: 'QA conflict', mappings: [p.mappings[0], { ...p.mappings[0], id: 'dup', control: 'deck.1.cue' }] };
      await cm.saveProfile(dup);
      return { same: JSON.stringify(imported.mappings.map((m) => [m.midi, m.control])) === JSON.stringify(p.mappings.map((m) => [m.midi, m.control])), conflicts: cm.findConflicts('qa-conflict').length };
    }, PROFILE_ID);
    expect(r.same, 'mappings survive export/import').toBe(true);
    expect(r.conflicts, 'same source bound twice in one layer').toBeGreaterThan(0);
  });

  it('shipped profiles never claim hardware testing without evidence', async (s) => {
    const r = await s.eval(() => window.__nexus.controllers.listProfiles().map((p) => ({ id: p.id, support: p.support })));
    s.note(`profiles: ${r.map((p) => `${p.id}(${p.support})`).join(', ')}`);
    expect(r.filter((p) => p.support === 'tested-on-hardware').map((p) => p.id), 'profiles claiming tested-on-hardware').toEqual([]);
  });

  it('MIDI messages are visible in diagnostics (onMessage)', async (s) => {
    const n = await s.eval(async (DEV) => { const got = []; const off = window.__nexus.controllers.onMessage((m) => got.push(m)); window.__fakeMidi.send(DEV, [0xb0, 0x30, 0x01]); await window.__qa.sleep(100); off(); return got.length; }, DEV);
    expect(n).toBeGreaterThan(0);
  });
}, { simulation: true });
