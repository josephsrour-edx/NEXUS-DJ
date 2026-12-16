/**
 * Output routing: multichannel destination with discrete stereo pairs
 * (master / booth / phones / deck direct outs), setSinkId device selection,
 * and the second-sink fallback for headphones on stereo-only devices.
 * Also opens external inputs (mic / line) with getUserMedia.
 */
import type { AudioOutputRouting } from '../core/types';

export const supportsSetSinkId = (): boolean =>
  typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;

export interface RouteSources { master: AudioNode | null; booth: AudioNode | null; phones: AudioNode | null; decks: (AudioNode | null)[] }

export class OutputRouter {
  private merger: ChannelMergerNode | null = null;
  private splitters: ChannelSplitterNode[] = [];
  private phonesStream: MediaStreamAudioDestinationNode | null = null;
  private phonesEl: HTMLAudioElement | null = null;
  maxChannels = 2;
  warnings: string[] = [];

  async setDevice(ctx: AudioContext, deviceId: string): Promise<void> {
    if (!supportsSetSinkId()) {
      if (deviceId) this.warnings.push('Output device selection (setSinkId) is not supported by this browser; using the system default');
      return;
    }
    const c = ctx as AudioContext & { setSinkId(id: string): Promise<void>; sinkId?: string };
    if ((c.sinkId ?? '') === deviceId) return;
    await c.setSinkId(deviceId);
  }

  build(ctx: AudioContext, routing: AudioOutputRouting, src: RouteSources): void {
    this.teardown();
    this.warnings = [];
    const dest = ctx.destination;
    const max = Math.max(1, dest.maxChannelCount || 2);
    const ch = Math.max(2, max);
    try {
      dest.channelCount = Math.min(ch, max);
      dest.channelCountMode = 'explicit';
      dest.channelInterpretation = 'discrete';
    } catch { /* stereo-only */ }
    this.maxChannels = dest.channelCount;
    const pairs = Math.max(1, Math.floor(this.maxChannels / 2));
    const merger = new ChannelMergerNode(ctx, { numberOfInputs: Math.max(2, this.maxChannels) });
    merger.connect(dest);
    this.merger = merger;

    const place = (node: AudioNode | null, pair: number | null, what: string) => {
      if (!node || pair === null) return false;
      if (pair < 0 || pair >= pairs) { this.warnings.push(`${what}: output pair ${pair + 1} not available (device has ${this.maxChannels} channels)`); return false; }
      const sp = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
      node.connect(sp);
      sp.connect(merger, 0, pair * 2);
      sp.connect(merger, 1, Math.min(pair * 2 + 1, this.maxChannels - 1));
      this.splitters.push(sp);
      return true;
    };

    place(src.master, routing.masterPair, 'Master');
    place(src.booth, routing.boothPair, 'Booth');
    const phonesPlaced = routing.phonesPair !== null && place(src.phones, routing.phonesPair, 'Headphones');
    if (!phonesPlaced && src.phones && routing.phonesDeviceId !== null) this.secondSink(ctx, src.phones, routing.phonesDeviceId);
    routing.deckDirectPairs?.forEach((p, i) => place(src.decks[i] ?? null, p, `Deck ${i + 1} direct out`));
  }

  /** Headphones on another device: MediaStream → <audio>.setSinkId (adds latency; see LIMITATIONS.md). */
  private secondSink(ctx: AudioContext, phones: AudioNode, deviceId: string): void {
    if (typeof Audio === 'undefined' || !('setSinkId' in HTMLMediaElement.prototype)) {
      this.warnings.push('Second output device for headphones is not supported by this browser');
      return;
    }
    const msd = new MediaStreamAudioDestinationNode(ctx, { channelCount: 2 });
    phones.connect(msd);
    const el = new Audio();
    el.autoplay = true;
    el.srcObject = msd.stream;
    (el as HTMLAudioElement & { setSinkId(id: string): Promise<void> }).setSinkId(deviceId)
      .then(() => el.play())
      .catch((e: unknown) => this.warnings.push(`Headphones device unavailable: ${String(e)}`));
    this.phonesStream = msd;
    this.phonesEl = el;
  }

  teardown(): void {
    for (const s of this.splitters) { try { s.disconnect(); } catch { /* */ } }
    this.splitters = [];
    try { this.merger?.disconnect(); } catch { /* */ }
    this.merger = null;
    if (this.phonesEl) { this.phonesEl.pause(); this.phonesEl.srcObject = null; this.phonesEl = null; }
    try { this.phonesStream?.disconnect(); } catch { /* */ }
    this.phonesStream = null;
  }
}

/** External input device (mic / line in), split into stereo pairs. */
export class ExternalInput {
  private stream: MediaStream | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private pairs: AudioNode[] = [];
  private opening: Promise<void> | null = null;
  deviceId: string | null = null;

  get isOpen(): boolean { return this.src !== null; }

  open(ctx: AudioContext, deviceId: string | null): Promise<void> {
    if (this.opening) return this.opening;
    this.opening = (async () => {
      this.close();
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('getUserMedia is not available');
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          echoCancellation: false, noiseSuppression: false, autoGainControl: false,
          channelCount: { ideal: 2 },
        },
      });
      this.stream = stream;
      this.deviceId = deviceId;
      const src = new MediaStreamAudioSourceNode(ctx, { mediaStream: stream });
      this.src = src;
      const n = Math.max(1, src.channelCount);
      const split = new ChannelSplitterNode(ctx, { numberOfOutputs: Math.max(2, n) });
      src.connect(split);
      for (let p = 0; p * 2 < Math.max(2, n); p++) {
        const m = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
        split.connect(m, Math.min(p * 2, n - 1), 0);
        split.connect(m, Math.min(p * 2 + 1, n - 1), 1);
        this.pairs.push(m);
      }
    })().finally(() => { this.opening = null; });
    return this.opening;
  }

  pair(i: number): AudioNode | null { return this.pairs[i] ?? this.pairs[0] ?? null; }

  close(): void {
    for (const p of this.pairs) { try { p.disconnect(); } catch { /* */ } }
    this.pairs = [];
    try { this.src?.disconnect(); } catch { /* */ }
    this.src = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
}
