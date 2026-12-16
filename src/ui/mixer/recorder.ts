/**
 * Mix recorder panel. Start/stop call IRecorder directly (the UI needs the
 * resulting Blob for the download link); `app.record` remains available for
 * MIDI/keyboard. The chosen format is persisted under the `recorder` setting.
 */
import type { RecordFormat, RecorderState } from '../../core/types';
import { h, setClass, setText, Scope, clear } from '../core/dom';
import type { Ui } from '../core/ui';
import { formatBytes, formatLongDuration, formatTime } from '../util/format';
import { meterFraction } from '../util/knobmath';

const FORMATS: { v: RecordFormat; label: string }[] = [
  { v: 'wav16', label: 'WAV 16-bit' }, { v: 'wav24', label: 'WAV 24-bit' }, { v: 'wav32f', label: 'WAV 32-bit float' }, { v: 'mp3', label: 'MP3' },
];
const BITRATES = [128, 192, 256, 320];

interface RecorderPrefs { format: RecordFormat; mp3Bitrate: number }

export function recorderPanel(u: Ui, scope: Scope): HTMLElement {
  const rec = u.app.engine.recorder;
  const prefs: RecorderPrefs = { format: 'wav16', mp3Bitrate: 320 };
  const fmtSel = h('select', { class: 'nx-select xs', title: 'Recording format' }, ...FORMATS.map((f) => h('option', { attrs: { value: f.v }, text: f.label })));
  const brSel = h('select', { class: 'nx-select xs', title: 'MP3 bitrate' }, ...BITRATES.map((b) => h('option', { attrs: { value: b }, text: `${b} kbps` })));
  void u.app.library.getSetting<RecorderPrefs>('recorder').then((p) => {
    if (p?.format) prefs.format = p.format;
    if (p?.mp3Bitrate) prefs.mp3Bitrate = p.mp3Bitrate;
    fmtSel.value = prefs.format;
    brSel.value = String(prefs.mp3Bitrate);
  }).catch(() => {});
  const savePrefs = () => {
    prefs.format = fmtSel.value as RecordFormat;
    prefs.mp3Bitrate = Number(brSel.value);
    void u.app.library.setSetting('recorder', { ...prefs });
  };
  fmtSel.addEventListener('change', savePrefs);
  brSel.addEventListener('change', savePrefs);

  const recBtn = h('button', { class: 'nx-cbtn rec', title: 'Start / stop recording the master output', attrs: { type: 'button' } }, h('span', { class: 'rec-dot' }), h('span', { class: 'rec-lbl', text: 'REC' }));
  const time = h('span', { class: 'rec-time' });
  const level = h('div', { class: 'rec-level' }, h('div', { class: 'rec-level-fill' }));
  const fill = level.firstElementChild as HTMLElement;
  const est = h('div', { class: 'rec-est' });
  const links = h('div', { class: 'rec-links' });
  let busy = false;

  const offerDownload = (blob: Blob, fileName: string) => {
    const url = URL.createObjectURL(blob);
    clear(links);
    links.append(h('a', { class: 'rec-dl', attrs: { href: url, download: fileName }, title: `Download ${fileName}`, text: `⬇ ${fileName} (${formatBytes(blob.size)})` }));
    scope.add(() => URL.revokeObjectURL(url));
  };

  recBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    try {
      const s = rec.getState();
      if (s.recording) {
        const r = await rec.stop();
        offerDownload(r.blob, r.fileName);
        u.toast(`Recording saved: ${r.fileName}`, 'info');
      } else {
        savePrefs();
        await rec.start({ format: prefs.format, mp3Bitrate: prefs.mp3Bitrate, source: 'master' });
      }
    } catch (e) {
      u.toast(`Recorder: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally { busy = false; }
  });

  const recover = async () => {
    const list = await u.guard('Recover', () => rec.listRecoverable());
    if (!list) return;
    if (!list.length) { u.toast('No interrupted recordings to recover', 'info'); return; }
    const body = h('div', { class: 'list-dialog' });
    const close = u.overlays.modal('Recover recordings', body, { buttons: [{ label: 'Close', action: () => {} }] });
    for (const it of list) {
      body.append(h('div', { class: 'list-row' },
        h('span', { text: `${new Date(it.startedAt).toLocaleString()} · ${formatBytes(it.bytes)}` }),
        h('button', { class: 'nx-btn primary', text: 'Recover', on: { click: async () => {
          const r = await u.guard('Recover', () => rec.recover(it.id));
          if (r) { offerDownload(r.blob, r.fileName); close(); u.toast(`Recovered ${r.fileName}`, 'info'); }
        } } })));
    }
  };

  const el = h('div', { class: 'rec-panel' },
    h('div', { class: 'sec-title', text: 'RECORDER' }),
    h('div', { class: 'rec-row' }, recBtn, time),
    level,
    h('div', { class: 'rec-row' }, fmtSel, brSel),
    est,
    h('div', { class: 'rec-row' }, h('button', { class: 'nx-btn xs', text: 'Recover…', title: 'Recover recordings interrupted by a crash', on: { click: () => void recover() } })),
    links);

  let lastErr: string | null = null;
  scope.add(u.loop.add(() => {
    let s: RecorderState;
    try { s = rec.getState(); } catch { return; }
    setClass(el, 'recording', s.recording);
    setClass(recBtn, 'lit', s.recording);
    setText(recBtn.lastElementChild!, s.recording ? (s.paused ? 'PAUSED' : 'STOP') : 'REC');
    setText(time, s.recording ? formatTime(s.elapsedSec, false) : '00:00');
    const lv = Math.max(s.level?.peakL ?? 0, s.level?.peakR ?? 0);
    const pct = `${(meterFraction(lv) * 100).toFixed(0)}%`;
    if (fill.style.width !== pct) fill.style.width = pct;
    setClass(level, 'clip', !!s.level?.clip);
    fmtSel.disabled = s.recording;
    brSel.disabled = s.recording;
    brSel.style.display = fmtSel.value === 'mp3' ? '' : 'none';
    setText(est, s.recording ? `${formatBytes(s.bytes)} · ${s.remainingSec != null ? `≈ ${formatLongDuration(s.remainingSec)} left` : 'space unknown'}` : s.remainingSec != null ? `≈ ${formatLongDuration(s.remainingSec)} disk space` : '');
    if (s.error && s.error !== lastErr) u.toast(`Recorder: ${s.error}`, 'error');
    lastErr = s.error;
  }));
  return el;
}
