/**
 * Typed access to AudioWorkletGlobalScope globals without polluting the
 * project-wide type environment (the DOM lib does not declare them).
 */
export interface WorkletProcessorBase {
  readonly port: MessagePort;
}
export type ProcessorCtor = new (options?: { processorOptions?: unknown; numberOfInputs?: number; numberOfOutputs?: number }) => WorkletProcessorBase;

interface WorkletScope {
  sampleRate: number;
  currentFrame: number;
  currentTime: number;
  AudioWorkletProcessor: ProcessorCtor;
  registerProcessor(name: string, ctor: unknown): void;
  performance?: { now(): number };
}

export const scope = globalThis as unknown as WorkletScope;

/** Monotonic ms clock for render-time measurement (performance.now if exposed, else Date.now). */
export const nowMs: () => number = scope.performance && typeof scope.performance.now === 'function'
  ? () => scope.performance!.now()
  : () => Date.now();
