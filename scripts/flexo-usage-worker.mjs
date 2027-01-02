import { parentPort, workerData } from 'node:worker_threads';
import { inspectUsage } from './inspect-flexo-usage.mjs';

// Never include model text, tokens or exception messages in a failed report.
try {
  const { options, request } = workerData;
  parentPort.postMessage(await inspectUsage(options, request));
} catch {
  parentPort.postMessage(null);
}
