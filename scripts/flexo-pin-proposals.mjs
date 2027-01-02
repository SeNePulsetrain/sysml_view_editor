// The inbox stores immutable revision references in memory. It never issues
// approvals, retains notation, or calls the write transport.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import Type from 'typebox';
import { Compile } from 'typebox/compile';
import { DrawingError } from './flexo-errors.mjs';
import {
  readBranchHead,
  readCommitSnapshot,
  readCommitInfo,
} from './flexo-reader.mjs';
import { canonicalUsages } from './flexo-pin-commit.mjs';
import { checkProposal } from './flexo-proposal-impact.mjs';
import { sourceLimits } from '../src/lib/workspace/project/index.ts';

const id = Type.String({
  pattern: '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$',
  maxLength: 36,
});
const uuid = Compile(id);
const change = {
  project: id,
  branch: id,
  base: id,
  library: id,
  from: id,
  to: id,
};
const compile = (shape) =>
  Compile(Type.Object(shape, { additionalProperties: false }));
const proposal = compile(change);
const transfer = compile({ ...change, id, previous: id });
const stale = () =>
  new DrawingError(
    409,
    'This proposal or its binding changed. Read the branch again.',
  );
const invalid = () =>
  new DrawingError(
    422,
    'Cannot verify the library proposal, its history or its impact.',
  );
const busy = () =>
  new DrawingError(429, 'Library proposal checks are busy. Try again later.');

function validate(scope, action, body) {
  const schema = action === 'propose' ? proposal : transfer;
  if (
    !schema.Check(body) ||
    body.library === body.project ||
    body.from === body.to ||
    body.base === body.previous
  )
    throw new DrawingError(400, 'Invalid library proposal.');
  if (body.project !== scope.project || body.branch !== scope.branch)
    throw new DrawingError(403, 'Outside the configured project or branch.');
  const { project, branch, base, library, from, to } = body;
  return [project, branch, base, library, from, to];
}

async function bindings(config, project, base) {
  const elements = [];
  await readCommitSnapshot(config, project, base, (item) => {
    if (item['@type'] === 'ProjectUsage') {
      if (elements.length >= sourceLimits.files - 1) throw invalid();
      elements.push(item);
    }
  });
  const pins = canonicalUsages(elements);
  if (pins.has(project)) throw invalid();
  return pins;
}

async function head(config, { project, branch }, expected) {
  const base = await readBranchHead(config, project, branch);
  if (!uuid.Check(base)) throw invalid();
  if (expected && expected !== base) throw stale();
  return base;
}

// Looking only at the two endpoints would miss a removed and recreated
// binding or a switch away from the reviewed revision and back again.
async function verifyLineage(config, body, usage) {
  const { project, base, previous, library, from } = body;
  const seen = new Set();
  let commit = base;
  while (commit !== previous) {
    if (seen.has(commit) || seen.size >= 8) throw stale();
    seen.add(commit);
    const meta = await readCommitInfo(config, project, commit);
    const parent = meta?.previousCommit?.['@id'];
    if (
      meta?.['@type'] !== 'Commit' ||
      meta['@id'] !== commit ||
      meta.owningProject?.['@id'] !== project ||
      !uuid.Check(parent)
    )
      throw stale();
    commit = parent;
    if (commit === previous) break;
    const pin = (await bindings(config, project, commit)).get(library);
    if (pin?.['@id'] !== usage || pin.usedCommit['@id'] !== from) throw stale();
  }
}

function previousEntry(entries, request, now) {
  const old = entries.get(request.id);
  const { previous, project, branch, library, from, to } = request;
  if (
    !old ||
    old.expires <= now ||
    !isDeepStrictEqual(old.ids, [project, branch, previous, library, from, to])
  )
    throw stale();
  return old;
}

export function libraryProposals(
  config,
  inspect,
  clock = () => performance.now(),
) {
  const { pinTarget: scope, team } = config;
  if (team) clock = team.clock;
  const memory = new Map();
  const records = () => (team ? team.entries() : memory);
  let active = 0;
  function prune(entries) {
    const now = clock();
    for (const [key, item] of entries)
      if (item.expires <= now) entries.delete(key);
  }
  function remember(entries, ids, usage, impact) {
    prune(entries);
    let count = 0;
    for (const [key, item] of entries) {
      if (isDeepStrictEqual(item.ids, ids) && item.usage === usage) {
        if (!isDeepStrictEqual(impact, item.impact)) throw stale();
        return key;
      }
      if (item.ids[2] === ids[2]) count++;
    }
    if (count >= 16) throw busy();
    if (entries.size >= 64) {
      const first = [...entries].find(([, v]) => v.ids[2] !== ids[2]);
      entries.delete(first[0]);
    }
    const key = randomUUID();
    entries.set(key, {
      ids,
      usage,
      impact: structuredClone(impact),
      expires: clock() + 8 * 60 * 60 * 1000,
    });
    return key;
  }

  async function list(settings, action) {
    const base = await head(settings, scope);
    const current = await bindings(settings, scope.project, base);
    await head(settings, scope, base);
    settings.signal.throwIfAborted();
    if (action === 'state') {
      const pins = [...current].map(([library, item]) => ({
        library,
        commit: item.usedCommit['@id'],
      }));
      return { ...scope, base, pins };
    }
    const entries = records();
    prune(entries);
    const proposals = [];
    for (const [id, { ids, usage, impact, author }] of entries) {
      const [, , old, library, from, to] = ids;
      const pin = current.get(library);
      if (
        old === base &&
        pin?.['@id'] === usage &&
        pin.usedCommit['@id'] === from
      )
        proposals.push({
          id,
          ...(author ? { author } : {}),
          library,
          from,
          to,
          impact: structuredClone(impact),
        });
    }
    return { ...scope, base, proposals };
  }

  async function submit(settings, action, request, actor) {
    const ids = validate(scope, action, request);
    const [project, branch, base, library, from, to] = ids;
    const prior =
      action === 'rebase' ? previousEntry(records(), request, clock()) : null;
    await head(settings, scope, base);
    const pin = (await bindings(settings, project, base)).get(library);
    if (!pin || pin.usedCommit['@id'] !== from) throw stale();
    const usage = pin['@id'];
    if (prior) {
      if (prior.usage !== usage) throw stale();
      await verifyLineage(settings, request, usage);
    }
    const checked = await inspect(ids, settings.signal);
    const { impact, report } = checkProposal(checked, ids);
    await head(settings, scope, base);
    settings.signal.throwIfAborted();
    const store = (entries) => {
      if (prior) previousEntry(entries, request, clock());
      return remember(entries, ids, usage, impact);
    };
    const id = team ? team.record(actor, request.id, store) : store(memory);
    return { project, branch, base, id, library, from, to, report, impact };
  }

  return async (action, body, signal, actor) => {
    if (active >= 2) throw busy();
    const settings = {
      ...config,
      signal: AbortSignal.any([signal, AbortSignal.timeout(285_000)]),
    };
    active++;
    try {
      settings.signal.throwIfAborted();
      if (action === 'state' || action === 'proposals')
        return await list(settings, action);
      if (action === 'propose' || action === 'rebase')
        return await submit(settings, action, body, actor);
      throw new DrawingError(400, 'Invalid library action.');
    } catch (error) {
      if (error instanceof DrawingError) throw error;
      throw invalid();
    } finally {
      active--;
    }
  };
}
