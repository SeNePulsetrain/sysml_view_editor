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

function collector(owner, observe) {
  const usages = [];
  function visit(element) {
    observe?.(owner, element);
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

async function readLibrary(options, pin, observe) {
  await verifyCommit(options, pin);
  const { visit, usages } = collector(pin.project, observe);
  const { text } = await readCommitSnapshot(
    options,
    pin.project,
    pin.commit,
    visit,
  );
  return { ...pin, documents: [{ name: 'generated.sysml', text }], usages };
}

async function dependencies(options, data, usages, verified, observe) {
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
  if (!verified) await verifyCommit(options, data);
  for (const pin of pending) {
    options.signal?.throwIfAborted();
    const prior = verified?.find(
      (item) => item.project === pin.project && item.commit === pin.commit,
    );
    const library = prior
      ? structuredClone(prior)
      : await readLibrary(options, pin, observe);
    bytes += Buffer.byteLength(library.documents[0].text);
    if (bytes > sourceLimits.bytes) invalid();
    enqueue(library.usages);
    libraries.push(library);
  }
  const result = { usages, libraries };
  try {
    resolveFlexoSources(data, result);
  } catch {
    invalid();
  }
  return result;
}

export async function checkoutWithLibraries(options, project, branch, observe) {
  if (options.drawings || options.drawing || options.imports) invalid();
  const timeout = AbortSignal.timeout(90_000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;
  const settings = { ...options, signal };
  const { visit, usages } = collector(project, observe);
  const data = await checkout(settings, project, branch, visit);
  if (!usages.length) return data;
  return {
    ...data,
    dependencies: await dependencies(
      settings,
      data,
      usages,
      undefined,
      observe,
    ),
  };
}

// No mutation or new branch selection: the consumer stays on the base commit.
// Only the directly bound library changes in the hypothetical source graph.
export function previewUsage(options, data, source, destination) {
  return simulate(options, data, source, destination);
}

// Only the checkout performed inside this call can supply already verified
// revisions. An incoming snapshot, another user or a later request cannot.
export async function readUsageSources(options, request) {
  if (request.length !== 3 && request.length !== 6) invalid();
  const [project, branch, commit, library, before, after] = request;
  const expected = readProjectRevision({ project, commit });
  const data = await checkoutWithLibraries(options, project, branch);
  if (data.commit.toLowerCase() !== expected.commit || !data.dependencies)
    invalid();
  if (request.length === 3)
    return { previous: projectGraph(data, data.dependencies) };
  return simulate(
    options,
    data,
    { project: library, commit: before },
    { project: library, commit: after },
    data.dependencies.libraries,
  );
}

async function simulate(options, data, source, destination, verified) {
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
    await dependencies(options, data, usages, verified),
  );
  const preview = previewLibraryChange(previous, proposed, {
    from,
    to,
    simulateRoot: true,
  });
  return { previous, proposed, preview };
}
