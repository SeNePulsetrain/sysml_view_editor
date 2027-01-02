import { parentPort, workerData } from 'node:worker_threads';
import { inspectUsage } from './inspect-flexo-usage.mjs';

// Never include model text, tokens or exception messages in a failed report.
try {
  const { options, request, withImpact } = workerData;
  parentPort.postMessage(await inspectUsage(options, request, withImpact));
} catch {
  parentPort.postMessage(null);
}
