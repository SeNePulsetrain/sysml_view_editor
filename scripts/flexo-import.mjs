import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  inspectImport,
  validAlias,
} from '../src/lib/workbench/entry/import-source.ts';
import { DrawingError } from './flexo-errors.mjs';
import { uuid } from './flexo-drawing.mjs';
import { available, reserve } from './flexo-library.mjs';
import {
  checkedStructure,
  projection,
  verifyProjection,
} from './flexo-structure-identity.mjs';
import { readCommit } from './flexo-reader.mjs';

const conflict = () =>
  new DrawingError(
    409,
    'Choose an unused alias, check the project limit and request a new review.',
  );
const busy = () => new DrawingError(503, 'Another import is in progress.');
const uncertain = () =>
  new DrawingError(
    502,
    'Creation may have succeeded. Check the project list before trying again.',
  );

function exact(body, keys) {
  return (
    body &&
    typeof body === 'object' &&
    Object.keys(body).length === keys.length &&
    keys.every(
      (key) => Object.hasOwn(body, key) && typeof body[key] === 'string',
    )
  );
}

// The qualified source stays in the checkpoint even when the notation service
// shortens local references. Require the exact generated graph on read-back.
export async function inspectSeed(text, converter) {
  const { parts } = checkedStructure(text);
  const originalNames = parts.map((item) => item.name);
  const expected = await projection(
    text,
    originalNames,
    undefined,
    false,
    converter,
  );
  const { importGraph, prepareLibrary, fromText, reconcile } =
    await import('./flexo-identity.mjs');
  using library = await prepareLibrary();
  using graph = importGraph(expected.elements, library);
  using parsed = fromText(text, library);
  reconcile(graph, parsed);
  return { text, originalNames, expected };
}

export async function verifyImportSeed(config, saved, current) {
  const initial =
    saved.commit === saved.seed
      ? current
      : await readCommit(config, saved.project, saved.seed);
  const plan = await inspectSeed(saved.importText, config.converter);
  verifyProjection(initial, plan.expected);
}

function canonicalInput(body) {
  if (!exact(body, ['alias', 'text']) || !validAlias(body.alias))
    throw new DrawingError(400, 'Invalid import request.');
  const result = inspectImport(body.text);
  if (!result.ok || result.text !== body.text)
    throw new DrawingError(422, 'Expected a supported normalized model.');
  return result.text;
}

// The caller receives a receipt only after the newly created project has a
// verified server snapshot and a matching durable local checkpoint.
async function publish(alias, plan, journal, open, drawings) {
  const session = await open(journal, plan);
  const saved = await journal.load();
  const project = uuid(session.project);
  const branch = uuid(session.branch);
  assert.ok(!drawings.some((d) => d.project === project || d.name === alias));
  assert.ok(
    saved.project === project &&
      saved.branch === branch &&
      saved.seed === saved.commit &&
      saved.importText === plan.text &&
      saved.editable === plan.text,
  );
  const commit = uuid(saved.commit);
  drawings.push({ ...session, name: alias });
  return { alias, project, branch, commit };
}

export function importSession({
  drawings,
  directory,
  converter,
  open,
  inspect = inspectSeed,
}) {
  const reviews = new Map();
  let active = false;
  let uncertainImport = false;
  async function check(alias) {
    if (
      drawings.some((item) => item.name === alias) ||
      !(await available(alias, directory))
    )
      throw conflict();
  }
  async function review(body) {
    const text = canonicalInput(body);
    const { alias } = body;
    await check(alias);
    let plan;
    try {
      plan = await inspect(text, converter);
    } catch {
      throw new DrawingError(
        422,
        'The model could not be verified by both engines.',
      );
    }
    const now = Date.now();
    for (const [key, entry] of reviews)
      if (entry.expires <= now) reviews.delete(key);
    if (reviews.size >= 8) reviews.delete(reviews.keys().next().value);
    const ticket = randomUUID();
    reviews.set(ticket, { alias, plan, expires: now + 300000 });
    return { ticket, alias, text, count: plan.expected.elements.length };
  }

  async function confirm(body) {
    if (!exact(body, ['ticket']))
      throw new DrawingError(400, 'Expected an import ticket.');
    const { ticket } = body;
    const entry = reviews.get(ticket);
    reviews.delete(ticket);
    if (!entry || entry.expires <= Date.now()) throw conflict();
    const { alias, plan } = entry;
    await check(alias);
    if (entry.expires <= Date.now()) throw conflict();
    let journal;
    try {
      journal = await reserve(alias, directory);
    } catch (error) {
      if (error.code === 'EEXIST') throw conflict();
      throw new DrawingError(503, 'Cannot reserve the import alias.');
    }
    try {
      return await publish(alias, plan, journal, open, drawings);
    } catch {
      // Keep the reservation even if the last acknowledgement was lost.
      uncertainImport = true;
      throw uncertain();
    }
  }

  async function exclusive(operation, body) {
    if (active) throw busy();
    active = true;
    try {
      return await operation(body);
    } finally {
      active = false;
    }
  }
  return {
    get uncertainImport() {
      return uncertainImport;
    },
    review: (body) => exclusive(review, body),
    confirm: (body) => exclusive(confirm, body),
  };
}
