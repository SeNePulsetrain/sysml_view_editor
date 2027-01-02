// Compare the named explicit views in two closed project graphs. Keep both
// the Go runtime and potentially source-bearing artifacts in a short-lived
// worker. Only the opt-in local report includes qualified names.
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { parentPort, workerData, Worker } from 'node:worker_threads';
import { compareParts, recordPart } from './flexo-part-impact.mjs';
import { isDeclaredMemberId } from '../src/lib/engines/opensysml/declarations.ts';
import { resolveProjectSources } from '../src/lib/workspace/project/project-usage.ts';

const limit = 32;
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

function invalid() {
  throw new Error('Cannot verify the complete view inventory.');
}

// Source ids and locations include the commit path and byte offsets. Compare
// selected subjects and projected nodes/edges by name, preserving ownership,
// render order and projected values. An unknown context has no stable match.
function projection({ selected = [], correspondence, artifact }) {
  const names = new Map();
  const ids = new Map();
  let stable = true;
  function identify({ id, qualifiedName }) {
    if (
      !id ||
      !qualifiedName ||
      (names.has(id) && names.get(id) !== qualifiedName) ||
      (ids.has(qualifiedName) && ids.get(qualifiedName) !== id)
    )
      stable = false;
    names.set(id, qualifiedName);
    ids.set(qualifiedName, id);
    return qualifiedName;
  }
  const selection = selected.map(identify).sort();
  for (const item of correspondence) identify(item.subject);
  const { kind, nodes, edges, shown } = artifact;
  const content = JSON.stringify(
    { selection, correspondence, kind, nodes, edges, shown },
    (key, value) => {
      if (key === 'origin' || key === 'expressionOrigin') return undefined;
      if (key === 'subject' || key === 'provider') return identify(value);
      if (key === 'context')
        return value.map((id) => {
          if (!names.get(id)) stable = false;
          return names.get(id);
        });
      if (value && typeof value === 'object' && !Array.isArray(value))
        return Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        );
      return value;
    },
  );
  // Don't retain up to 64 projections with repeated attributes in memory.
  return stable ? hash(content) : null;
}

function inventory(evaluations) {
  const named = new Map();
  let unavailable = 0;
  for (const value of evaluations) {
    const { view, status, renderStatus, artifact } = value;
    if (!view || named.has(view) || named.size >= limit) invalid();
    const available =
      status === 'complete' &&
      renderStatus === 'available' &&
      Array.isArray(artifact?.nodes) &&
      Array.isArray(artifact.edges) &&
      Array.isArray(value.correspondence);
    if (!available) unavailable++;
    named.set(view, {
      available,
      content: available ? projection(value) : null,
    });
  }
  return { named, counts: { views: named.size, unavailable } };
}

function difference(before, after) {
  if (!before) return 'added';
  if (!after) return 'removed';
  if (before.available !== after.available)
    return after.available ? 'recovered' : 'lost';
  if (!before.content || !after.content) return 'unverified';
  return before.content === after.content ? 'unchanged' : 'changed';
}

// The counters partition the union of qualified names. An unavailable added
// or removed view is also accounted for by its side's unavailable counter.
export function compareEvaluatedViews(previous, proposed) {
  const current = inventory(previous);
  const candidate = inventory(proposed);
  const names = new Set([...current.named.keys(), ...candidate.named.keys()]);
  const summary = {
    current: current.counts,
    candidate: candidate.counts,
    added: 0,
    removed: 0,
    changed: 0,
    lost: 0,
    recovered: 0,
    unchanged: 0,
    unverified: 0,
  };
  const views = [...names].sort().map((view) => {
    const status = difference(
      current.named.get(view),
      candidate.named.get(view),
    );
    summary[status]++;
    return { view, status };
  });
  return { summary, views };
}

async function startEngine() {
  const asset = (file) =>
    readFile(new URL('../static/vendor/opensysml/' + file, import.meta.url));
  const stamp = JSON.parse(await asset('provenance.json'));
  const binary = await asset('sysml-wasm.wasm');
  if (
    stamp.bridge !== 'studio_evaluate_view_v1' ||
    stamp.binaryHash !== hash(binary) ||
    stamp.runtimeHash !== hash(await asset('wasm_exec.js')) ||
    stamp.builderHash !==
      hash(await readFile(new URL('./prepare-opensysml.mjs', import.meta.url)))
  )
    invalid();
  await import('../static/vendor/opensysml/wasm_exec.js');
  const go = new globalThis.Go();
  const { instance } = await WebAssembly.instantiate(binary, go.importObject);
  void go.run(instance);
  return (method, params) => {
    const reply = JSON.parse(
      globalThis.sysmlWasm.call(method, JSON.stringify(params)),
    );
    if (reply.error || !reply.result) invalid();
    return reply.result;
  };
}

// Follow the editor's named declaration traversal and element bound. Reject
// an incomplete inventory instead of comparing an arbitrary prefix.
function viewNames(call, { roots, modelHash }, parts) {
  const pending = roots.flatMap((root) =>
    (root.childIds ?? []).map((id) => ({ id, ownerId: null })),
  );
  const seen = new Set();
  const views = [];
  for (const { id, ownerId } of pending) {
    if (seen.has(id) || id.endsWith('::') || !isDeclaredMemberId(id, ownerId))
      continue;
    const { symbol } = call('GetSymbol', { modelHash, symbolId: id });
    if (symbol?.id !== id) invalid();
    if (!symbol.name) continue;
    if (seen.size >= 2000) invalid();
    seen.add(id);
    if (parts) recordPart(parts, symbol);
    if (symbol.kind === 'viewUsage') {
      if (views.length >= limit) invalid();
      views.push(id);
    }
    for (const child of symbol.childIds ?? [])
      pending.push({ id: child, ownerId: id });
  }
  return views;
}

function* evaluate(call, documents, parts) {
  const parsed = call('ParseSources', {
    documents: documents.map(({ name, text }) => ({
      name,
      content: text,
      language: 'sysml',
    })),
    strictConformance: true,
  });
  const { modelHash, diagnostics = [] } = parsed;
  if (!modelHash || !parsed.roots?.length) invalid();
  // An unresolved reference can invalidate every view. Preserve that loss
  // without attributing the model-wide diagnostic to an individual view.
  const errors = diagnostics.filter((item) => item.severity === 'error');
  if (errors.some((item) => item.code !== 'unresolved')) invalid();
  const names = viewNames(call, parsed, parts);
  if (!names.length && errors.length) invalid();
  for (const view of names) {
    const value = call('EvaluateView', { modelHash, view });
    if (
      value.schemaVersion !== 1 ||
      value.view !== view ||
      value.modelHash !== modelHash
    )
      invalid();
    if (errors.length && value.renderStatus === 'available') invalid();
    yield value;
  }
}

async function inspect({ previous, proposed, details }) {
  const call = await startEngine();
  const before = details ? new Map() : null;
  const after = details ? new Map() : null;
  const result = compareEvaluatedViews(
    evaluate(call, previous, before),
    evaluate(call, proposed, after),
  );
  return details
    ? { ...result, ...compareParts(before, after) }
    : result.summary;
}

if (workerData?.task === 'library-view-impact') {
  parentPort.postMessage(await inspect(workerData).catch(() => null));
}

async function run(previous, proposed, details) {
  let worker;
  try {
    const before = resolveProjectSources(previous);
    const after = resolveProjectSources(proposed);
    if (!isDeepStrictEqual(before.revisions[0], after.revisions[0])) invalid();
    worker = new Worker(new URL(import.meta.url), {
      workerData: {
        task: 'library-view-impact',
        previous: before.documents,
        proposed: after.documents,
        details,
      },
      env: {},
      execArgv: [],
      stdout: true,
      stderr: true,
    });
    worker.stdout.resume();
    worker.stderr.resume();
    const options = { signal: AbortSignal.timeout(45_000) };
    const [result] = await Promise.race([
      once(worker, 'message', options),
      once(worker, 'exit', options).then(invalid),
    ]);
    if (!result) invalid();
    return result;
  } catch {
    invalid();
  } finally {
    await worker?.terminate();
  }
}

export async function libraryImpact(previous, proposed) {
  return run(previous, proposed, false);
}

export async function libraryImpactDetails(previous, proposed) {
  return run(previous, proposed, true);
}
