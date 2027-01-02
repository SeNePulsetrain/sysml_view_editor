// Resolve only explicit, immutable project references. All network access stays
// in the loopback reader. Never infer a dependency from a SysML import name.
import {
  checkout,
  readCommitInfo,
  readCommitSnapshot,
  FlexoReaderError,
} from './flexo-reader.mjs';
import { previewLibraryChange } from '../src/lib/workspace/project/project-usage-preview.ts';
import {
  readProjectRevision,
  resolveProjectSources,
  readProjectSnapshot,
} from '../src/lib/workspace/project/project-usage.ts';
import { sourceLimits } from '../src/lib/workspace/project/index.ts';
import {
  resolveFlexoSources,
  projectGraph,
} from '../src/lib/workspace/project/flexo-sources.ts';

function invalid() {
  throw new FlexoReaderError(
    'Cannot resolve ProjectUsage. Check project permissions, exact commits, cycles and source limits.',
  );
}

function usage(element) {
  const project = element.usedProject?.['@id'];
  try {
    const read = (key) =>
      readProjectRevision({ project, commit: element[key]?.['@id'] });
    const result = read(
      Object.hasOwn(element, 'usedCommit') ? 'usedCommit' : 'usedProjectCommit',
    );
    if (
      Object.hasOwn(element, 'usedProjectCommit') &&
      result.commit !== read('usedProjectCommit').commit
    )
      invalid();
    return result;
  } catch {
    invalid();
  }
}

function collector() {
  const usages = [];
  function visit(element) {
    if (element['@type'] !== 'ProjectUsage') return;
    if (usages.length >= sourceLimits.files - 1) invalid();
    const pin = usage(element);
    if (usages.some((other) => other.project === pin.project)) invalid();
    usages.push(pin);
  }
  return { usages, visit };
}

async function verifyCommit(options, { project, commit }) {
  const meta = await readCommitInfo(options, project, commit);
  if (
    meta?.['@type'] !== 'Commit' ||
    meta['@id'] !== commit ||
    meta.owningProject?.['@id'] !== project
  )
    invalid();
}

async function dependencies(options, data, usages) {
  const pinned = new Map([
    [data.project.toLowerCase(), data.commit.toLowerCase()],
  ]);
  const pending = [];
  const libraries = [];
  let bytes = Buffer.byteLength(data.text);

  function enqueue(pins) {
    for (const pin of pins) {
      const known = pinned.get(pin.project);
      if (known && known !== pin.commit) invalid();
      if (known) continue;
      if (pinned.size >= sourceLimits.files) invalid();
      pinned.set(pin.project, pin.commit);
      pending.push(pin);
    }
  }
  enqueue(usages);
  await verifyCommit(options, data);
  for (const pin of pending) {
    await verifyCommit(options, pin);
    const child = collector();
    const { text } = await readCommitSnapshot(
      options,
      pin.project,
      pin.commit,
      child.visit,
    );
    bytes += Buffer.byteLength(text);
    if (bytes > sourceLimits.bytes) invalid();
    enqueue(child.usages);
    libraries.push({
      ...pin,
      documents: [{ name: 'generated.sysml', text }],
      usages: child.usages,
    });
  }
  const result = { usages, libraries };
  try {
    resolveFlexoSources(data, result);
  } catch {
    invalid();
  }
  return result;
}

export async function checkoutWithLibraries(options, project, branch) {
  if (options.drawings || options.drawing || options.imports) invalid();
  const timeout = AbortSignal.timeout(90_000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;
  const settings = { ...options, signal };
  const { visit, usages } = collector();
  const data = await checkout(settings, project, branch, visit);
  if (!usages.length) return data;
  return { ...data, dependencies: await dependencies(settings, data, usages) };
}

// No mutation or new branch selection: the consumer stays on the base commit.
// Only the directly bound library changes in the hypothetical source graph.
export async function previewUsage(options, data, source, destination) {
  if (options.drawings || options.drawing || options.imports) invalid();
  const from = readProjectRevision(source);
  const to = readProjectRevision(destination);
  const previous = projectGraph(data, data.dependencies);
  resolveProjectSources(previous);
  const root = readProjectSnapshot(previous.projects[0]);
  if (
    from.project !== to.project ||
    from.commit === to.commit ||
    !root.usages.some(
      (u) => u.project === from.project && u.commit === from.commit,
    )
  )
    invalid();
  const usages = root.usages.map((u) => (u.project === from.project ? to : u));
  const proposed = projectGraph(
    data,
    await dependencies(options, data, usages),
  );
  const preview = previewLibraryChange(previous, proposed, {
    from,
    to,
    simulateRoot: true,
  });
  return { previous, proposed, preview };
}
