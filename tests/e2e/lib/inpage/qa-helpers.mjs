// In-page helpers (window.__qa) used by e2e specs via page.evaluate. Self-contained (serialised by Playwright).
// They only talk to the app through window.__nexus (the AppContext) and the documented contracts.
export function qaHelpersInit(cfg = {}) {
  if (window.__qa) return;
  const FIX = cfg.fixtureBase ?? '/__fixtures/';
  const MIME = { wav: 'audio/wav', aiff: 'audio/aiff', aif: 'audio/aiff', mp3: 'audio/mpeg', flac: 'audio/flac', m4a: 'audio/mp4', ogg: 'audio/ogg', opus: 'audio/ogg', png: 'image/png' };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const trackIdsByName = new Map();

  // ───────────── DSP utilities (test-side analysis of captured audio) ─────────────
  function fft(re, im) { // in-place radix-2
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
    for (let len = 2; len <= n; len <<= 1) {
      const a = (-2 * Math.PI) / len; const wr = Math.cos(a), wi = Math.sin(a);
      for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < len / 2; k++) { const ur = re[i + k], ui = im[i + k]; const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci; const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr; re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } }
    }
  }
  /** Averaged power spectrum (Hann, 8192) of a mono signal. */
  function spectrum(x, sr, n = 8192) {
    const p = new Float64Array(n / 2); let frames = 0;
    for (let s = 0; s + n <= x.length; s += n / 2) {
      const re = new Float64Array(n), im = new Float64Array(n);
      for (let i = 0; i < n; i++) re[i] = x[s + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
      fft(re, im); for (let k = 0; k < n / 2; k++) p[k] += re[k] * re[k] + im[k] * im[k]; frames++;
    }
    if (frames) for (let k = 0; k < n / 2; k++) p[k] /= frames;
    return { p, binHz: sr / n };
  }
  const dsp = {
    mono(chs) { const n = chs[0].length; const m = new Float32Array(n); for (const c of chs.slice(0, 2)) for (let i = 0; i < n; i++) m[i] += c[i] / Math.min(2, chs.length); return m; },
    rms(x) { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, x.length)); },
    peak(x) { let p = 0; for (let i = 0; i < x.length; i++) p = Math.max(p, Math.abs(x[i])); return p; },
    db: (v) => (v > 0 ? 20 * Math.log10(v) : -Infinity),
    /** Energy (dB, relative) in [lo,hi) Hz. */
    bandDb(x, sr, lo, hi) { const { p, binHz } = spectrum(x, sr); let e = 1e-20; for (let k = Math.ceil(lo / binHz); k < Math.min(p.length, hi / binHz); k++) e += p[k]; return 10 * Math.log10(e); },
    /** Dominant frequency with parabolic interpolation (Hz) in [lo,hi]. */
    dominantHz(x, sr, lo = 20, hi = 20000) {
      const n = 32768 <= x.length ? 32768 : 1 << Math.floor(Math.log2(x.length));
      const { p, binHz } = spectrum(x, sr, n); let best = -1, bk = 0;
      for (let k = Math.max(1, Math.ceil(lo / binHz)); k < Math.min(p.length - 1, hi / binHz); k++) if (p[k] > best) { best = p[k]; bk = k; }
      const a = Math.log(p[bk - 1] + 1e-30), b = Math.log(p[bk] + 1e-30), c = Math.log(p[bk + 1] + 1e-30);
      return (bk + (0.5 * (a - c)) / (a - 2 * b + c)) * binHz;
    },
    /** Frequency from zero-crossings (precise for clean sines). */
    zeroCrossHz(x, sr) {
      let first = -1, last = -1, count = 0;
      for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) { const t = i - 1 + (-x[i - 1]) / (x[i] - x[i - 1]); if (first < 0) first = t; last = t; count++; }
      return count > 1 ? ((count - 1) * sr) / (last - first) : 0;
    },
    /** Quadrature timecode decode: unwrapped phase per sample (radians). */
    quadPhase(L, R) { const n = L.length; const ph = new Float64Array(n); let off = 0, prev = 0; for (let i = 0; i < n; i++) { let a = Math.atan2(L[i], R[i]); if (i) { let d = a - prev; if (d > Math.PI) off -= 2 * Math.PI; else if (d < -Math.PI) off += 2 * Math.PI; } prev = a; ph[i] = a + off; } return ph; },
    /** Find samples where the per-sample phase step deviates from the median step (= jumps). */
    phaseJumps(L, R, minAmp = 0.05, thresholdRad = 0.02) {
      const n = L.length; const raw = new Float64Array(n); for (let i = 0; i < n; i++) raw[i] = Math.atan2(L[i], R[i]);
      const steps = []; for (let i = 1; i < n; i++) { let d = raw[i] - raw[i - 1]; d -= 2 * Math.PI * Math.round(d / (2 * Math.PI)); steps.push(d); }
      const valid = steps.filter((_, i) => Math.hypot(L[i], R[i]) > minAmp && Math.hypot(L[i + 1], R[i + 1]) > minAmp);
      const sorted = [...valid].sort((a, b) => a - b); const med = sorted[sorted.length >> 1] ?? 0;
      const jumps = [];
      for (let i = 0; i < steps.length; i++) {
        if (Math.hypot(L[i], R[i]) < minAmp || Math.hypot(L[i + 1], R[i + 1]) < minAmp) continue;
        let dev = steps[i] - med; dev -= 2 * Math.PI * Math.round(dev / (2 * Math.PI));
        if (Math.abs(dev) > thresholdRad) jumps.push({ sample: i + 1, deviation: dev });
      }
      return { medianStep: med, jumps };
    },
    /** Onsets: first sample above threshold after `holdoff` samples of quiet. */
    onsets(x, thr = 0.05, holdoff = 2000) { const out = []; let last = -Infinity; for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > thr) { if (i - last > holdoff) out.push(i); last = i; } return out; },
    firstAbove(x, thr) { for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > thr) return i; return -1; },
    /** Normalised cross-correlation lag (samples) of b against a within ±maxLag. */
    xcorrLag(a, b, maxLag) { let best = -Infinity, bl = 0; for (let l = -maxLag; l <= maxLag; l++) { let s = 0; for (let i = Math.max(0, -l); i < a.length && i + l < b.length; i++) s += a[i] * b[i + l]; if (s > best) { best = s; bl = l; } } return bl; },
  };

  // ───────────── WAV blob inspection (recorder output) ─────────────
  async function inspectWav(blob) {
    const b = new Uint8Array(await blob.arrayBuffer()); const dv = new DataView(b.buffer);
    const id = (p) => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
    if (id(0) !== 'RIFF' || id(8) !== 'WAVE') return { valid: false, reason: `magic ${id(0)}/${id(8)}`, bytes: b.length };
    let p = 12, fmt = null, data = null; const chunks = [];
    while (p + 8 <= b.length) { const c = id(p), sz = dv.getUint32(p + 4, true); chunks.push(c); if (c === 'fmt ') fmt = { format: dv.getUint16(p + 8, true), channels: dv.getUint16(p + 10, true), sampleRate: dv.getUint32(p + 12, true), blockAlign: dv.getUint16(p + 20, true), bits: dv.getUint16(p + 22, true) }; if (c === 'data') data = { offset: p + 8, size: sz }; p += 8 + sz + (sz & 1); }
    if (!fmt || !data) return { valid: false, reason: 'missing fmt/data', chunks };
    const riffOk = dv.getUint32(4, true) === b.length - 8; const dataOk = data.offset + data.size <= b.length;
    const frames = Math.floor(Math.min(data.size, b.length - data.offset) / fmt.blockAlign);
    // decode channel 0 for a content check
    const ch0 = new Float32Array(frames); const bps = fmt.bits / 8; const isFloat = fmt.format === 3 || (fmt.format === 0xfffe && fmt.bits === 32 && false);
    for (let i = 0; i < frames; i++) { const q = data.offset + i * fmt.blockAlign; ch0[i] = isFloat ? dv.getFloat32(q, true) : fmt.bits === 16 ? dv.getInt16(q, true) / 32768 : fmt.bits === 24 ? (((b[q] | (b[q + 1] << 8) | (b[q + 2] << 16)) << 8) >> 8) / 8388608 : dv.getInt32(q, true) / 2147483648; }
    return { valid: riffOk && dataOk, riffOk, dataOk, chunks, fmt, frames, duration: frames / fmt.sampleRate, bytes: b.length, peak: dsp.peak(ch0), rms: dsp.rms(ch0), dominantHz: frames > 8192 ? dsp.dominantHz(ch0, fmt.sampleRate) : null, bps };
  }

  // ───────────── App access ─────────────
  const ctx = () => { const c = window.__nexus; if (!c) throw new Error('NEXUS_NOT_EXPOSED: window.__nexus (AppContext) is missing'); return c; };
  const slimTrack = (t) => t && ({ id: t.id, title: t.title, artist: t.artist, album: t.album, genre: t.genre, year: t.year, comment: t.comment, bpm: t.bpm, key: t.key, duration: t.duration, fileName: t.fileName, format: t.format, artworkId: t.artworkId, analysisStatus: t.analysisStatus, analysisError: t.analysisError ?? null, missing: t.missing, fingerprint: t.fingerprint, source: t.source?.kind });
  const slimAnalysis = (a) => a && ({ version: a.version, duration: a.duration, bpm: a.bpm, bpmConfidence: a.bpmConfidence, beatGrid: a.beatGrid, key: a.key, keyConfidence: a.keyConfidence, lufs: a.lufs, peakDb: a.peakDb, autoGainDb: a.autoGainDb, silence: a.silence, phrases: a.phrases?.length, energy: a.energy, waveform: a.waveform && { pps: a.waveform.pointsPerSecond, len: a.waveform.peak?.length, nonZero: a.waveform.peak ? a.waveform.peak.some((v) => v > 0) : false } });

  const qa = {
    sleep, dsp, inspectWav, slimTrack, slimAnalysis,
    ctx,
    has: () => !!window.__nexus,
    async ready(timeoutMs = 20000) {
      const t0 = performance.now();
      while (!window.__nexus) { if (performance.now() - t0 > timeoutMs) return { ok: false, reason: 'window.__nexus not exposed' }; await sleep(100); }
      if (window.__nexusReady) await window.__nexusReady;
      try { await ctx().engine.resume(); } catch (e) { return { ok: false, reason: 'engine.resume failed: ' + e.message }; }
      return { ok: true };
    },
    async fixtureFile(name) {
      const r = await fetch(FIX + encodeURIComponent(name)); if (!r.ok) throw new Error(`fixture ${name}: HTTP ${r.status}`);
      const blob = await r.blob(); const ext = name.split('.').pop().toLowerCase();
      return new File([blob], name, { type: MIME[ext] ?? 'application/octet-stream', lastModified: 1767225600000 });
    },
    async importFixtures(names) {
      const files = []; for (const n of names) files.push(await qa.fixtureFile(n));
      const recs = await ctx().library.importFiles(files);
      for (const t of recs) trackIdsByName.set(t.fileName, t.id);
      return recs.map(slimTrack);
    },
    async trackId(name) {
      if (trackIdsByName.has(name)) return trackIdsByName.get(name);
      const { tracks } = await ctx().library.queryTracks({ text: name.replace(/\.[^.]+$/, ''), limit: 50 });
      const t = tracks.find((x) => x.fileName === name);
      if (t) { trackIdsByName.set(name, t.id); return t.id; }
      const [rec] = await qa.importFixtures([name]);
      if (!rec) throw new Error(`import of ${name} returned no track`);
      return rec.id;
    },
    /** Wait until analysis is stored for every id (or an error is recorded). */
    async waitAnalysis(ids, timeoutMs = 120000) {
      const lib = ctx().library; const out = {}; const t0 = performance.now();
      ctx().analyze(ids);
      for (const id of ids) {
        for (;;) {
          const a = await lib.getAnalysis(id);
          if (a) { out[id] = { ok: true, analysis: slimAnalysis(a) }; break; }
          const t = await lib.getTrack(id);
          if (t?.analysisStatus === 'error') { out[id] = { ok: false, error: t.analysisError ?? 'analysis error' }; break; }
          if (performance.now() - t0 > timeoutMs) { out[id] = { ok: false, error: `timeout (status ${t?.analysisStatus})` }; break; }
          await sleep(250);
        }
      }
      return out;
    },
    /** Load fixture `name` on deck (0-based) and wait until the deck reports it. */
    async load(deck, name, timeoutMs = 30000) {
      const id = await qa.trackId(name);
      await ctx().loadTrack(deck, id);
      const t0 = performance.now();
      for (;;) { const s = ctx().engine.decks[deck].getState(); if (s.trackId === id && s.playState !== 'loading' && s.duration > 0) return { trackId: id, state: s }; if (performance.now() - t0 > timeoutMs) throw new Error(`deck ${deck + 1} did not finish loading ${name} (state ${s.playState})`); await sleep(50); }
    },
    dispatch(id, value = 1, extra = {}) { return ctx().controls.dispatch(id, { value, source: 'ui', ...extra }); },
    async press(id, holdMs = 30) { const a = qa.dispatch(id, 1); await sleep(holdMs); qa.dispatch(id, 0); return a; },
    deck: (i) => ({ ...ctx().engine.decks[i].getState() }),
    decks: () => ctx().engine.decks.map((d) => ({ ...d.getState() })),
    meters: () => JSON.parse(JSON.stringify(ctx().engine.mixer.getMeters())),
    stats: () => ({ ...ctx().engine.getStats() }),
    /** Average meter readings over ms (meters are instantaneous). */
    async meterAvg(ms = 1000, every = 50) {
      const acc = { master: 0, phones: 0, booth: 0, channels: [0, 0, 0, 0] }; let n = 0;
      for (let t = 0; t < ms; t += every) { const m = ctx().engine.mixer.getMeters(); acc.master += Math.max(m.master.peakL, m.master.peakR); acc.phones += Math.max(m.phones.peakL, m.phones.peakR); acc.booth += Math.max(m.booth.peakL, m.booth.peakR); m.channels.forEach((c, i) => { acc.channels[i] += Math.max(c.peakL, c.peakR); }); n++; await sleep(every); }
      return { master: acc.master / n, phones: acc.phones / n, booth: acc.booth / n, channels: acc.channels.map((v) => v / n) };
    },
    /** Sample all deck states + wall clock for `ms`. */
    async sampleDecks(ms, every = 100) { const out = []; for (let t = 0; t <= ms; t += every) { out.push({ t: performance.now(), decks: qa.decks() }); await sleep(every); } return out; },
    /** Record the master output (tap) and return summary features computed in-page. */
    async captureFeatures(ms, what = {}) {
      const cap = await window.__qaTap.record(ms, what);
      const [L, R] = cap.channels; const m = dsp.mono([L, R]); const sr = cap.sampleRate;
      const f = { frames: cap.frames, sampleRate: sr, peak: dsp.peak(m), rmsDb: dsp.db(dsp.rms(m)), rmsL: dsp.db(dsp.rms(L)), rmsR: dsp.db(dsp.rms(R)) };
      if (what.bands) f.bands = Object.fromEntries(Object.entries(what.bands).map(([k, [lo, hi]]) => [k, dsp.bandDb(m, sr, lo, hi)]));
      if (what.dominant) f.dominantHz = dsp.dominantHz(m, sr, ...(what.dominant === true ? [] : what.dominant));
      if (what.zeroCross) f.zeroCrossHz = dsp.zeroCrossHz(m, sr);
      if (what.extraChannels && cap.channels.length > 2) f.extra = cap.channels.slice(2).map((c) => dsp.db(dsp.rms(c)));
      return f;
    },
    tapContexts: () => (window.__qaTap ? window.__qaTap.contexts() : []),
  };
  window.__qa = qa;
}
