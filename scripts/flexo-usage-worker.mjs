import { parentPort, workerData } from 'node:worker_threads';
import { locateElement } from './flexo-library-location.mjs';
import { inspectUsage } from './inspect-flexo-usage.mjs';

// Never include model text, tokens or exception messages in a failed report.
try {
  const { options, request, withImpact } = workerData;
  parentPort.postMessage(
    !withImpact && (request.length === 4 || request.length === 5)
      ? await locateElement(options, request)
      : await inspectUsage(options, request, withImpact),
  );
} catch {
  parentPort.postMessage(null);
}
