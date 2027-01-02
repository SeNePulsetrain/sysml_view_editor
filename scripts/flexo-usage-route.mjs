import { readLocations } from './flexo-library-location.mjs';
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { checkImpactDetails } from '../src/lib/workspace/project/proposal-impact.ts';
import { readUsageReport } from '../src/lib/workspace/project/usage-report.ts';
import { FlexoReaderError } from './flexo-reader.mjs';

export function usageRoute(url) {
  const typing = url.endsWith('/typing');
  const match =
    /^\/flexo-api\/projects\/([a-f\d-]{36})\/branches\/([a-f\d-]{36})\/usage\/([a-f\d-]{36})(?:\/elements\/([a-f\d-]{36})|\/([a-f\d-]{36})\/([a-f\d-]{36})\/([a-f\d-]{36}))?$/i.exec(
      typing ? url.slice(0, -7) : url,
    );
  if (!match) return;
  const ids = match.slice(1).filter(Boolean);
  if (typing && ids.length !== 4) return;
  if (ids.every((id) => /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)))
    return typing ? [...ids, 'typing'] : ids;
}

// Share work only within the same launcher and only while a check runs.
// A later request always verifies the consuming branch from scratch.
export function sharedChecks(run) {
  const pending = new Map();
  return async (request, client) => {
    client.throwIfAborted();
    const key = JSON.stringify(request);
    let task = pending.get(key);
    if (!task) {
      if (pending.size >= 2)
        throw new FlexoReaderError(
          'Library checks are busy. Try again shortly.',
        );
      const controller = new AbortController();
      const result = run(request, controller.signal);
      task = { controller, result, clients: 0 };
      pending.set(key, task);
    }
    task.clients++;
    const cancel = Promise.withResolvers();
    const leave = () => {
      if (--task.clients === 0) {
        pending.delete(key);
        task.controller.abort();
      }
    };
    const stop = () => {
      leave();
      cancel.reject(client.reason);
    };
    client.addEventListener('abort', stop, { once: true });
    try {
      return await Promise.race([task.result, cancel.promise]);
    } finally {
      client.removeEventListener('abort', stop);
      if (!client.aborted) leave();
    }
  };
}

// CPU-intensive toolkit calls run outside the launcher's event loop.
export function usageInspector({ endpoint, token, size }, withImpact = false) {
  return sharedChecks(async (request, client) => {
    const signal = AbortSignal.any([client, AbortSignal.timeout(120_000)]);
    signal.throwIfAborted();
    const worker = new Worker(
      new URL('./flexo-usage-worker.mjs', import.meta.url),
      {
        env: {},
        execArgv: [],
        workerData: { options: { endpoint, token, size }, request, withImpact },
      },
    );
    try {
      const [data] = await once(worker, 'message', { signal });
      if (withImpact) {
        const details = checkImpactDetails(data.details);
        return {
          report: readUsageReport(data.report, request),
          impact: details.summary,
          details,
        };
      }
      return request.length === 4 || request.length === 5
        ? readLocations(data, request)
        : readUsageReport(data, request);
    } catch {
      throw new FlexoReaderError(
        'Cannot verify the library snapshot. Check permissions and reopen the project.',
      );
    } finally {
      await worker.terminate();
    }
  });
}
