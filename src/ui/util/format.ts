/** Pure formatting helpers used across the UI (unit-tested in Node). */
import type { KeyNotation, MusicalKey, TempoRange } from '../../core/types';

/** "mm:ss.t" (tenths optional). Negative values are prefixed with "-". Hours roll into minutes. */
export function formatTime(sec: number | null | undefined, tenths = true): string {
  if (sec == null || !Number.isFinite(sec)) return tenths ? '--:--.-' : '--:--';
  const neg = sec < 0;
  let t = Math.abs(sec);
  // round to the displayed precision first so 59.96 -> 1:00.0 instead of 0:60.0
  t = tenths ? Math.floor(t * 10 + 1e-6) / 10 : Math.floor(t + 1e-6);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  const ss = tenths ? s.toFixed(1).padStart(4, '0') : String(Math.floor(s)).padStart(2, '0');
  return `${neg ? '-' : ''}${String(m).padStart(2, '0')}:${ss}`;
}

/** Remaining time, always shown negative ("-03:12.4"). */
export function formatRemaining(position: number, duration: number): string {
  if (!Number.isFinite(duration) || duration <= 0) return formatTime(null);
  const r = Math.max(0, duration - position);
  return r === 0 ? formatTime(0) : formatTime(-r);
}

/** Track duration "m:ss" (library table). */
export function formatDuration(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return '';
  const t = Math.round(sec);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

export function formatBpm(bpm: number | null | undefined, digits = 2): string {
  if (bpm == null || !Number.isFinite(bpm) || bpm <= 0) return '--.--';
  return bpm.toFixed(digits);
}

/** Tempo fader position (−1..1) scaled by range → "+2.35%". */
export function formatTempoPct(pitchFader: number, range: TempoRange): string {
  const pct = pitchFader * range;
  const digits = range >= 50 ? 1 : 2;
  const v = Math.abs(pct) < 0.5 * 10 ** -digits ? 0 : pct;
  return `${v > 0 ? '+' : v < 0 ? '-' : '±'}${Math.abs(v).toFixed(digits)}%`;
}

/** Effective tempo change from a rate multiplier → "+1.20%". */
export function formatRatePct(rate: number): string {
  const pct = (rate - 1) * 100;
  const v = Math.abs(pct) < 0.005 ? 0 : pct;
  return `${v > 0 ? '+' : v < 0 ? '-' : '±'}${Math.abs(v).toFixed(2)}%`;
}

const SHARP_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

function mod12(n: number): number { return ((Math.round(n) % 12) + 12) % 12; }

/** Camelot / Open Key wheel number (1..12) for a key. */
export function wheelNumber(key: MusicalKey, system: 'camelot' | 'openkey'): number {
  // Minor keys sit on the same number as their relative major.
  const majorTonic = key.mode === 'major' ? mod12(key.tonic) : mod12(key.tonic + 3);
  const fifths = mod12(majorTonic * 7); // C=0, G=1, D=2 ...
  return system === 'camelot' ? mod12(fifths + 7) + 1 : fifths + 1;
}

/**
 * Format a key in the user's notation. `shift` (semitones) is applied first
 * so the deck can show the *playing* key when key shift is active.
 */
export function formatKey(key: MusicalKey | null | undefined, notation: KeyNotation, shift = 0): string {
  if (!key || !Number.isFinite(key.tonic)) return '—';
  const k: MusicalKey = { tonic: mod12(key.tonic + shift), mode: key.mode };
  switch (notation) {
    case 'camelot': return `${wheelNumber(k, 'camelot')}${k.mode === 'major' ? 'B' : 'A'}`;
    case 'openkey': return `${wheelNumber(k, 'openkey')}${k.mode === 'major' ? 'd' : 'm'}`;
    default: return `${SHARP_FLAT[k.tonic]}${k.mode === 'minor' ? 'm' : ''}`;
  }
}

/** Parse a user-typed key in any notation ("8A", "1d", "F#m", "Bb") → MusicalKey. */
export function parseKey(text: string): MusicalKey | null {
  const s = text.trim();
  let m = /^(\d{1,2})\s*([AaBbDdMm])$/.exec(s);
  if (m) {
    const n = Number(m[1]);
    if (n < 1 || n > 12) return null;
    const letter = m[2].toLowerCase();
    const camelot = letter === 'a' || letter === 'b';
    const minor = letter === 'a' || letter === 'm';
    const fifths = camelot ? mod12(n - 1 - 7) : n - 1;
    const majorTonic = mod12(fifths * 7); // 7 is its own inverse mod 12
    return { tonic: minor ? mod12(majorTonic - 3) : majorTonic, mode: minor ? 'minor' : 'major' };
  }
  m = /^([A-Ga-g])([#b♯♭]?)\s*(m|min|minor|maj|major)?$/.exec(s);
  if (!m) return null;
  const base: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
  let t = base[m[1].toLowerCase()];
  if (m[2] === '#' || m[2] === '♯') t += 1;
  if (m[2] === 'b' || m[2] === '♭') t -= 1;
  const minor = !!m[3] && m[3].startsWith('m') && !m[3].startsWith('maj');
  return { tonic: mod12(t), mode: minor ? 'minor' : 'major' };
}

/** Beat-length labels: 0.25 → "1/4", 2 → "2". */
export function formatBeats(beats: number | null | undefined): string {
  if (beats == null || !Number.isFinite(beats) || beats <= 0) return '—';
  if (beats >= 1) return Number.isInteger(beats) ? String(beats) : beats.toFixed(2);
  const inv = Math.round(1 / beats);
  return Math.abs(1 / inv - beats) < 1e-6 ? `1/${inv}` : beats.toFixed(3);
}

export function formatSemitones(st: number): string {
  if (!st) return '±0';
  return `${st > 0 ? '+' : '-'}${Math.abs(st)}`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : v < 10 ? 1 : 0)} ${u[i]}`;
}

/** Long durations for disk estimates: "2 h 13 min". */
export function formatLongDuration(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return '—';
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

export function formatDb(db: number, digits = 1): string {
  if (!Number.isFinite(db)) return '-∞ dB';
  return `${db > 0 ? '+' : ''}${db.toFixed(digits)} dB`;
}

export function formatDate(ms: number | null | undefined): string {
  if (!ms) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Sampler / pad sizes used in control ids: 0.25 → "1_4", 2 → "2". */
export function beatsToIdSuffix(beats: number): string {
  return beats >= 1 ? String(beats) : `1_${Math.round(1 / beats)}`;
}
