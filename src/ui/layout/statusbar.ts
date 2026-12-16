/** Status bar: DSP load, dropouts, latency, clock, MIDI activity, analysis queue, recording. */
import type { AnalysisProgress, EngineStats, TrackId } from '../../core/types';
import { h, setClass, setText, Scope } from '../core/dom';
import type { Ui } from '../core/ui';
import { formatTime } from '../util/format';

export function statusBar(u: Ui, scope: Scope, openSettings: (tab?: string) => void): HTMLElement {
  const dsp = h('span', { class: 'sb-val' });
  const dspBar = h('span', { class: 'sb-bar' }, h('span'));
  const drop = h('span', { class: 'sb-val' });
  const lat = h('span', { class: 'sb-val' });
  const sr = h('span', { class: 'sb-val' });
  const eng = h('span', { class: 'sb-val' });
  const midiLed = h('span', { class: 'sb-led', title: 'MIDI / HID activity' });
  const midiDev = h('span', { class: 'sb-val' });
  const ana = h('span', { class: 'sb-val' });
  const anaBar = h('span', { class: 'sb-bar' }, h('span'));
  const rec = h('span', { class: 'sb-rec' });
  const ui = h('span', { class: 'sb-val', title: 'UI frame cost' });
  const clock = h('span', { class: 'sb-clock' });
  const item = (label: string, title: string, ...c: Node[]) => h('span', { class: 'sb-item', title }, h('span', { class: 'sb-lbl', text: label }), ...c);
  const el = h('footer', { class: 'statusbar', role: 'status' },
    item('ENGINE', 'Audio engine state', eng),
    item('DSP', 'Audio thread load', dspBar, dsp),
    item('DROPOUTS', 'Audio glitches detected', drop),
    item('LATENCY', 'Base + output latency', lat),
    item('SR', 'Sample rate', sr),
    h('button', { class: 'sb-item sb-btn', title: 'Controllers — open settings', on: { click: () => openSettings('controllers') } }, h('span', { class: 'sb-lbl', text: 'MIDI' }), midiLed, midiDev),
    item('ANALYSIS', 'Background analysis queue', anaBar, ana),
    rec,
    h('span', { class: 'wf-spacer' }),
    item('UI', 'UI time per frame', ui),
    clock);

  // MIDI activity
  let lastMsg = 0;
  try { scope.add(u.app.controllers.onMessage(() => { lastMsg = performance.now(); })); } catch { /* controllers not ready */ }

  // analysis progress
  const jobs = new Map<TrackId, AnalysisProgress>();
  scope.add(u.app.events.on('analysis-progress', (p) => { if (p.stage === 'done') jobs.delete(p.trackId); else jobs.set(p.trackId, p); }));
  scope.add(u.app.events.on('analysis-done', (id) => { jobs.delete(id); }));
  // toasts from the app
  scope.add(u.app.events.on('toast', (msg, level) => u.toast(msg, level)));

  let frame = 0;
  scope.add(u.loop.add((now) => {
    setClass(midiLed, 'on', now - lastMsg < 120);
    if (frame++ % 15 !== 0) return; // ~4 Hz text updates
    let s: EngineStats | null = null;
    try { s = u.app.engine.getStats(); } catch { s = null; }
    if (s) {
      setText(eng, s.state === 'running' ? `${s.backend.toUpperCase()}` : s.state.toUpperCase());
      setClass(eng, 'warn', s.state !== 'running');
      const load = Math.max(0, Math.min(1, s.dspLoad));
      setText(dsp, `${Math.round(load * 100)}%`);
      (dspBar.firstElementChild as HTMLElement).style.width = `${load * 100}%`;
      setClass(dspBar, 'hot', load > 0.75);
      setText(drop, String(s.dropouts));
      setClass(drop, 'warn', s.dropouts > 0);
      setText(lat, `${((s.baseLatency + s.outputLatency) * 1000).toFixed(1)} ms`);
      setText(sr, `${(s.sampleRate / 1000).toFixed(1)} kHz`);
    }
    let devs = 0;
    try { devs = u.app.controllers.listDevices().filter((d) => d.connected).length; } catch { devs = 0; }
    setText(midiDev, devs ? `${devs} device${devs > 1 ? 's' : ''}` : 'none');
    if (jobs.size) {
      const arr = [...jobs.values()];
      const avg = arr.reduce((a, p) => a + p.progress, 0) / arr.length;
      setText(ana, `${arr.length} running · ${arr[0].stage}`);
      (anaBar.firstElementChild as HTMLElement).style.width = `${avg * 100}%`;
    } else {
      setText(ana, 'idle');
      (anaBar.firstElementChild as HTMLElement).style.width = '0%';
    }
    let rs = null;
    try { rs = u.app.engine.recorder.getState(); } catch { rs = null; }
    setText(rec, rs?.recording ? `● REC ${formatTime(rs.elapsedSec, false)}` : '');
    setClass(rec, 'on', !!rs?.recording);
    setText(ui, `${u.loop.lastCost.toFixed(1)} ms`);
    const d = new Date();
    setText(clock, `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
  }));
  return el;
}
