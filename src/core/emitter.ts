/** Tiny typed event emitter used by every module (no dependencies). */
export class Emitter<Events extends Record<string, unknown[]>> {
  private map = new Map<keyof Events, Set<(...a: any[]) => void>>();
  on<K extends keyof Events>(ev: K, cb: (...a: Events[K]) => void): () => void {
    let s = this.map.get(ev);
    if (!s) this.map.set(ev, (s = new Set()));
    s.add(cb);
    return () => s!.delete(cb);
  }
  emit<K extends keyof Events>(ev: K, ...args: Events[K]): void {
    const s = this.map.get(ev);
    if (!s) return;
    for (const cb of [...s]) {
      try { cb(...args); } catch (e) { console.error(`[emitter] ${String(ev)} handler failed`, e); }
    }
  }
  clear(): void { this.map.clear(); }
}
