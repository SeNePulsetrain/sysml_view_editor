import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, open, readdir, readFile, unlink } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { DrawingError } from './flexo-errors.mjs';
import {
  checkedLayout,
  layoutDefinition,
  readLayoutKey,
  readLayoutRequest,
} from '../src/lib/workbench/entry/shared-view.ts';

const digest = (value) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stale = () =>
  new DrawingError(
    409,
    'The layout or model changed. Download your project and reopen Shared views.',
  );
const invalid = () =>
  new DrawingError(400, 'Invalid layout. Check the current model and diagram.');
const unavailable = () =>
  new DrawingError(
    503,
    'The layout could not be verified. Keep your local copy and reopen Shared views.',
  );

export function layoutRoute(url) {
  const match =
    /^\/flexo-api\/projects\/([a-f0-9-]{36})\/branches\/([a-f0-9-]{36})\/views\/([a-f0-9-]{36})\/([A-Za-z_]\w{0,63})\/(structure|overview|package)(?:\/(prior|[1-9]\d{0,14}))?$/.exec(
      url,
    );
  if (!match) return;
  const [, project, branch, commit, owner, kind, revision] = match;
  try {
    return {
      key: readLayoutKey({ project, branch, commit, owner, kind }),
      ...(revision === 'prior'
        ? { prior: true }
        : { version: revision ? Number(revision) : undefined }),
    };
  } catch {
    throw invalid();
  }
}

// Only look behind a verified, current branch head. The client cannot request
// a free-standing commit or supply source for a historical layout.
export async function previousLayout(root, key, text, history) {
  if (
    history.project !== key.project ||
    history.branch !== key.branch ||
    history.commit !== key.commit ||
    history.text !== text
  )
    throw stale();
  for (const change of history.changes) {
    const prior = { ...key, commit: change.parent };
    // Definitions can first appear in this window. Never continue through
    // a point at which the selected view has no owner.
    try {
      layoutDefinition(change.before, prior);
    } catch {
      break;
    }
    const revision = await versionedLayout(root, { key: prior }, change.before);
    if (revision.presentation) return { history, revision };
  }
  return { history, revision: null };
}

async function current(directory) {
  const files = await readdir(directory, { withFileTypes: true }).catch(
    (error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    },
  );
  let count = 0,
    head = 0;
  for (const entry of files) {
    if (!/^\d+\.json$/i.test(entry.name)) continue;
    const number = Number.parseInt(entry.name, 10);
    if (!entry.isFile() || number < 1 || entry.name !== number + '.json')
      throw unavailable();
    count++;
    head = Math.max(head, number);
  }
  // With unique canonical positive numbers, count === head means no gaps.
  // Never iterate to an arbitrarily large number found in a filename.
  if (count !== head) throw unavailable();
  return head;
}

async function load(directory, key, sourceHash, version, latest) {
  if (!version) return { ...key, version: 0, latest: 0, presentation: null };
  const saved = JSON.parse(
    await readFile(new URL(version + '.json', directory), 'utf8'),
  );
  if (saved.version !== version || saved.latest !== version)
    throw unavailable();
  return checkedLayout({ ...saved, latest }, key, sourceHash);
}

// A readable head alone cannot establish that the intervening versions
// can be replayed. Keep file handles and memory bounded even for long histories.
async function verifiedRevision(directory, key, sourceHash, version, latest) {
  if (!latest) return load(directory, key, sourceHash, 0, 0);
  const batchSize = 8;
  let selected, modelHash;
  for (let first = 1; first <= latest; first += batchSize) {
    const length = Math.min(batchSize, latest - first + 1);
    const entries = await Promise.all(
      Array.from({ length }, (_, i) =>
        load(directory, key, sourceHash, first + i, latest),
      ),
    );
    for (const entry of entries) {
      modelHash ??= entry.presentation.modelHash;
      if (entry.presentation.modelHash !== modelHash) throw unavailable();
      if (entry.version === version) selected = entry;
    }
  }
  if (!selected) throw unavailable();
  return selected;
}

// Publish a fully flushed immutable revision. The link fails if another
// launcher has already won the race from the same layout version.
async function append(directory, next) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = new URL(randomUUID() + '.tmp', directory);
  const file = await open(path, 'wx', 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(next));
      await file.sync();
    } finally {
      await file.close();
    }
    await link(path, new URL(next.version + '.json', directory)).catch(
      (error) => {
        if (error.code === 'EEXIST') throw stale();
        throw error;
      },
    );
  } finally {
    await unlink(path);
  }
}

export async function versionedLayout(root, route, text, body) {
  const { key, version } = route;
  const { project, branch, commit, owner, kind } = key;
  const directory = new URL(
    digest([project, branch, commit, owner, kind]) + '/',
    root,
  );
  let sourceHash;
  try {
    sourceHash = digest(layoutDefinition(text, key).documents);
  } catch {
    throw invalid();
  }
  try {
    const latest = await current(directory);
    if (version > latest)
      throw new DrawingError(404, 'Unknown layout version.');
    const saved = await verifiedRevision(
      directory,
      key,
      sourceHash,
      version ?? latest,
      latest,
    );
    if (body === undefined) return saved;
    if (version) throw invalid();
    let next;
    try {
      const { base, presentation } = readLayoutRequest(body);
      next = checkedLayout(
        { ...key, version: base + 1, latest: base + 1, presentation },
        key,
        sourceHash,
      );
    } catch {
      throw invalid();
    }
    if (next.version !== latest + 1) throw stale();
    if (
      saved.presentation &&
      saved.presentation.modelHash !== next.presentation.modelHash
    )
      throw stale();
    if (isDeepStrictEqual(next.presentation, saved.presentation))
      throw new DrawingError(
        409,
        'This layout already matches the saved version.',
      );
    await append(directory, next);
    return await load(directory, key, sourceHash, next.version, next.version);
  } catch (error) {
    if (error instanceof DrawingError) throw error;
    throw unavailable();
  }
}
