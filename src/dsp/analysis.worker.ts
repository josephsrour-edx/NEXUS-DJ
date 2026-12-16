/// <reference lib="webworker" />
import type { ToWorker } from './protocol';
import { handleRequest } from './worker-handler';

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = (ev: MessageEvent<ToWorker>) => {
  handleRequest(ev.data, (msg, transfer) => scope.postMessage(msg, transfer ?? []));
};
