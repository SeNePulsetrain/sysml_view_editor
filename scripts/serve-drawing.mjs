import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { branchVersion, uuid } from './flexo-drawing.mjs';
import { checkout, readCommit, readNotation } from './flexo-reader.mjs';
import { drawing as source, prepareRename } from './flexo-rename.mjs';
import {
  checkpoint,
  emptyModel,
  seedSource,
  record,
  description,
  sameProject,
} from './flexo-checkpoint.mjs';
import {
  prepareChange,
  verifyChange,
  verifyConversion,
} from './flexo-addition.mjs';
import {
  prepareStructure,
  verifyStructureBase,
  verifyStructureChange,
  verifyReversal,
} from './flexo-structure.mjs';
import { configuredConverter } from './flexo-convert.mjs';
import {
  importSession,
  inspectSeed,
  verifyImportSeed,
} from './flexo-import.mjs';
import { verifyProjection } from './flexo-structure-identity.mjs';
import { openLibrary } from './flexo-library.mjs';
import {
  recoverChange,
  verifySuccessor,
  receiptSuffix,
  verifyReceipt,
} from './flexo-save-recovery.mjs';
import { withCheckpointReview } from './flexo-checkpoint-review.mjs';
import { readTransferHistory } from './flexo-transfer-history.mjs';
import { previewTransfer } from './flexo-transfer.mjs';
import { transferSession } from './flexo-transfer-session.mjs';
import { sharedTransfers } from './flexo-shared-transfer.mjs';
import { createFlexoServer } from './serve-flexo.mjs';
import { historyReader } from './flexo-history.mjs';

import { BranchBusyError, DrawingError } from './flexo-errors.mjs';
const conflict = () =>
  new DrawingError(
    412,
    'The Flexo branch changed. Download your local copy and reopen the project.',
  );
const unknown = () =>
  new DrawingError(
    502,
    'The server may have saved the change. Do not retry. Download your local copy and check the branch.',
  );

function matches(body, names) {
  return (
    body &&
    typeof body === 'object' &&
    Object.keys(body).length === names.length &&
    names.every((k) => typeof body[k] === 'string')
  );
}

function reviewFields(plan) {
  return {
    element: plan.element,
    oldName: plan.oldName,
    newName: plan.newName,
    oldType: plan.oldType,
    newType: plan.newType,
    ...(plan.kind ? { owner: plan.owner, kind: plan.kind } : {}),
  };
}

function reviewRequest(body, { project, branch, commit }) {
  const reversible = body?.reversal === 'required';
  const fields = ['project', 'branch', 'commit', 'text'];
  if (reversible) fields.push('reversal');
  if (
    !matches(body, fields) ||
    body.project !== project ||
    body.branch !== branch ||
    body.commit !== commit
  )
    throw conflict();
  return reversible;
}

// Only server-produced changes cross this boundary. The browser never supplies a
// graph, destination or conditional header when confirming a reviewed change.
export function drawingSession(
  before,
  publish,
  prepare = prepareRename,
  resolution,
) {
  const { project, branch } = before;
  const tickets = new Map();
  let state = 'ready';
  const transfer = resolution
    ? transferSession(project, branch, resolution, (next) => {
        tickets.clear();
        before = next;
        state = 'ready';
      })
    : undefined;
  function ready() {
    if (state === 'unknown') throw unknown();
    if (state === 'busy') throw new BranchBusyError();
    if (state === 'saving')
      throw new DrawingError(
        409,
        'Another save is in progress. Check the branch.',
      );
    if (state !== 'ready') throw conflict();
  }
  const transfers =
    transfer &&
    sharedTransfers(
      tickets,
      resolution,
      () => {
        ready();
        return before;
      },
      transfer,
    );
  async function history(signal, page) {
    ready();
    const head = before;
    const result = await resolution.history(head, signal, page);
    ready();
    if (before !== head) throw conflict();
    return result;
  }
  async function inspect(body, issueTicket) {
    ready();
    const base = before;
    const { commit } = base;
    const reversible = reviewRequest(body, base);
    let plan;
    try {
      plan = await prepare(base, body.text);
      if (reversible) await resolution.verifyReversal(base, plan);
    } catch {
      throw new DrawingError(
        422,
        'Could not verify this change. Check the name and apply one supported edit at a time.',
      );
    }
    ready();
    if (before.commit !== commit) throw conflict();
    const ticket = issueTicket ? register(plan, commit) : undefined;
    return {
      ...(ticket ? { ticket } : {}),
      project,
      branch,
      commit,
      ...reviewFields(plan),
      ...(reversible ? { reversible: true } : {}),
    };
  }
  // A proposal from a preview client must not evict a writer's review.
  function register(plan, commit) {
    if (tickets.size >= 16) tickets.delete(tickets.keys().next().value);
    const ticket = randomUUID();
    tickets.set(ticket, {
      plan,
      commit,
      expires: Date.now() + 300000,
      ...(resolution?.version ? { before, version: resolution.version() } : {}),
    });
    return ticket;
  }
  async function confirm(body) {
    ready();
    const entry = matches(body, ['ticket']) && tickets.get(body.ticket);
    if (!entry || entry.expires <= Date.now())
      throw new DrawingError(
        409,
        'This review is invalid or expired. Review the change again.',
      );
    if (entry.commit !== before.commit) {
      transfers?.reject(entry, body.ticket);
      throw conflict();
    }
    state = 'saving';
    try {
      const result = await publish(entry.plan, before);
      assert.ok(
        result.project === project &&
          result.branch === branch &&
          result.commit !== before.commit &&
          result.editable === entry.plan.text,
      );
      before = result;
      state = 'ready';
      return { commit: result.commit };
    } catch (error) {
      if (error instanceof BranchBusyError) {
        state = 'busy';
        transfer?.block(before, entry.plan, body.ticket);
        throw error;
      }
      if (error instanceof DrawingError && error.status === 412) {
        state = 'stale';
        transfer?.block(before, entry.plan, body.ticket);
        throw conflict();
      }
      state = 'unknown';
      throw unknown();
    }
  }
  return {
    project,
    branch,
    review: (body) => inspect(body, true),
    preview: (body) => inspect(body, false),
    confirm,
    ownsTicket: (ticket) => tickets.has(ticket),
    ...(resolution?.history ? { history } : {}),
    ...(transfers
      ? {
          checkTransfer: transfers.checkTransfer,
          acceptTransfer: transfers.acceptTransfer,
        }
      : {}),
    editableSource: (s) =>
      state === 'ready' &&
      s.project === project &&
      s.branch === branch &&
      s.commit === before.commit &&
      s.text === before.text &&
      s.count === before.count
        ? (before.editable ?? before.text)
        : undefined,
  };
}

// A failed read during verification can follow a successful write. Only the
// conditional POST distinguishes a busy transaction from a stale branch.
export function checkedResponse(response, conditionalWrite) {
  if (conditionalWrite && response.status === 409) throw new BranchBusyError();
  if (conditionalWrite && response.status === 412) throw conflict();
  assert.ok(response.ok, 'Flexo returned HTTP ' + response.status);
  return response;
}
function api({ token, endpoint }) {
  assert.equal(endpoint, 'http://127.0.0.1:8183');
  assert.ok(token && /^[!-~]+$/.test(token));
  return async (path, body, tag) => {
    const response = await fetch(endpoint + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: 'Bearer ' + token,
        'Content-Type':
          typeof body === 'string' ? 'text/plain' : 'application/json',
        ...(tag ? { 'If-Match': tag } : {}),
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(90000),
    });
    return checkedResponse(response, body !== undefined && tag !== undefined);
  };
}

async function newProject(request) {
  const name = 'Drawing-' + randomUUID();
  const created = await (
    await request('/projects', {
      '@type': 'Project',
      name,
      description,
    })
  ).json();
  assert.equal(created.name, name);
  assert.equal(created['@type'], 'Project');
  return projectTarget(request, created);
}

function projectTarget(request, created) {
  const name = created.name;
  const project = uuid(created['@id']);
  const branch = uuid(created.defaultBranch?.['@id']);
  const root = '/projects/' + project;
  async function version() {
    const response = await request(root + '/branches/' + branch);
    const tag = branchVersion(response);
    const item = await response.json();
    assert.ok(
      item['@type'] === 'Branch' &&
        item['@id'] === branch &&
        item.owningProject?.['@id'] === project,
    );
    return { tag, head: uuid(item.head?.['@id']) };
  }
  async function post(data, tag) {
    const commit = await (
      await request(
        root + '/commits?branchId=' + branch + '&validate=reject',
        data,
        tag,
      )
    ).json();
    assert.ok(
      commit['@type'] === 'Commit' && commit.owningProject?.['@id'] === project,
    );
    return uuid(commit['@id']);
  }
  return { name, project, branch, root, version, post };
}

async function readDrawing(config, target) {
  const elements = [];
  const snapshot = await checkout(config, target.project, target.branch, (e) =>
    elements.push(e),
  );
  return { ...snapshot, elements };
}

export function verifyFirstCommit(history, project, commit, initial) {
  // Flexo hides the automatically created empty root. Its first user commit
  // has an explicit null parent. Later edits must match a visible predecessor.
  const parent = history.previousCommit;
  assert.ok(
    history['@id'] === commit &&
      history['@type'] === 'Commit' &&
      history.owningProject?.['@id'] === project &&
      (parent === null || parent?.['@id'] === initial),
    'Unexpected import history',
  );
}

async function verifyStableBranch(target, base) {
  // A checkout verifies a pinned commit. The branch can still move while
  // fetching later pages or reconstructing the original model.
  assert.deepEqual(
    await target.version(),
    base,
    'Branch changed during verification',
  );
}

async function recoverImport(config, journal) {
  const intent = await journal.pending();
  if (!intent) return;
  const request = api(config);
  const project = await (await request('/projects/' + intent.project)).json();
  const target = projectTarget(request, project);
  assert.ok(
    target.name === intent.name &&
      target.project === intent.project &&
      target.branch === intent.branch,
  );
  const base = await target.version();
  assert.ok(base.head !== intent.initial && base.tag !== intent.tag);
  const history = await (
    await request(target.root + '/commits/' + base.head)
  ).json();
  verifyFirstCommit(history, target.project, base.head, intent.initial);
  const plan = await inspectSeed(intent.text, config.converter);
  const snapshot = await readDrawing(config, target);
  assert.equal(snapshot.commit, base.head);
  verifyProjection(snapshot, plan.expected);
  const saved = record(
    target,
    { ...snapshot, editable: plan.text, originalNames: plan.originalNames },
    base,
    base.head,
    plan.text,
  );
  sameProject(saved, project);
  await verifyStableBranch(target, base);
  await journal.save(saved);
  return saved;
}

async function startDrawing(config, request, initialText = source, plan) {
  const target = await newProject(request);
  const initial = await target.version();
  if (plan) await config.journal.begin(target, initial, initialText);
  const seed = await target.post(initialText, initial.tag);
  const base = await target.version();
  const before = await readDrawing(config, target);
  assert.ok(
    base.tag !== initial.tag && base.head === seed && before.commit === seed,
  );
  if (plan) {
    verifyProjection(before, plan.expected);
    before.editable = plan.text;
    before.originalNames = plan.originalNames;
    const history = await (
      await request(target.root + '/commits/' + seed)
    ).json();
    verifyFirstCommit(history, target.project, seed, initial.head);
    await verifyStableBranch(target, base);
    return { target, base, before, seed };
  }
  assert.ok(
    before.count === (initialText === source ? 19 : 5) &&
      before.text === initialText,
  );
  if (initialText !== source) {
    before.editable = initialText;
    before.originalNames = [];
  }
  if (config.structure) await verifyStructureBase(before, config.converter);
  else if (config.converter) await verifyConversion(before, config.converter);
  return { target, base, before, seed };
}

// A crash can leave an intent after its confirmed checkpoint was flushed.
// The receipt belongs to that immutable commit, even if a peer has moved on.
async function verifyRecordedSave(request, target, saved, pending) {
  assert.ok(
    pending.project === saved.project &&
      pending.branch === saved.branch &&
      saved.tag !== pending.tag,
  );
  const history = await (
    await request(target.root + '/commits/' + saved.commit)
  ).json();
  verifySuccessor(history, target, saved.commit, pending.commit);
  verifyReceipt(history, pending);
  assert.equal(saved.editable, pending.text);
}

async function resolvePending(config, request, target, saved, base, pending) {
  assert.ok(
    pending.project === saved.project && pending.branch === saved.branch,
  );
  if (base.head !== saved.commit) {
    const history = await (
      await request(target.root + '/commits/' + base.head)
    ).json();
    const snapshot = await readDrawing(config, target);
    saved = await recoverChange(
      config,
      target,
      saved,
      base,
      snapshot,
      history,
      pending,
    );
  } else if (pending.commit !== saved.commit) {
    await verifyRecordedSave(request, target, saved, pending);
  } else {
    // The original POST can still be in flight. A GET of the old head
    // provides no evidence of rejection, even if its tag is unchanged.
    throw unknown();
  }
  assert.equal(base.tag, saved.tag);
  await verifyStableBranch(target, base);
  await config.journal.finishChange(pending, saved);
  return saved;
}

async function inspectUpdates(
  config,
  request,
  target,
  previous,
  base,
  version,
  rejected,
) {
  const history = await readTransferHistory(
    previous,
    version.head,
    async (id) => (await request(target.root + '/commits/' + id)).json(),
  );
  const current = await readDrawing(config, target);
  const proposal = await previewTransfer(
    previous,
    rejected,
    base,
    version,
    current,
    history,
    config.converter,
    async (id) => ({
      ...(await readCommit(config, target.project, id)),
      branch: target.branch,
    }),
  );
  await verifyStableBranch(target, version);
  return { ...proposal, version };
}

async function resumeUpdatedImport(
  config,
  request,
  target,
  saved,
  base,
  pending,
) {
  assert.ok(config.structure && base.tag !== saved.tag);
  if (pending) {
    assert.notEqual(base.tag, pending.tag);
    await verifyRecordedSave(request, target, saved, pending);
  }
  const previous = {
    ...(await readCommit(config, target.project, saved.commit)),
    branch: target.branch,
    editable: saved.editable,
    originalNames: saved.originalNames,
  };
  await verifyImportSeed(config, saved, previous);
  const { next, intermediate } = await inspectUpdates(
    config,
    request,
    target,
    previous,
    { head: saved.commit, tag: saved.tag },
    base,
  );
  if (pending) {
    assert.ok(
      [...intermediate, next].every(
        (step) => step.commit.toLowerCase() !== pending.commit.toLowerCase(),
      ),
    );
    await config.journal.finishChange(pending, saved);
  } else {
    assert.equal(await config.journal.pendingChange(), undefined);
    assert.deepEqual(await config.journal.load(), saved);
  }
  return {
    target,
    base,
    before: next,
    seed: saved.seed,
    saved,
    previous: [{ commit: saved.commit, text: saved.editable }, ...intermediate],
  };
}

async function resumeDrawing(config, request, saved) {
  const project = await (
    await request('/projects/' + uuid(saved.project))
  ).json();
  sameProject(saved, project);
  assert.ok(config.structure || seedSource(saved.editable) === source);
  const target = projectTarget(request, project);
  const base = await target.version();
  if (saved.version === 2) {
    assert.ok(
      config.imports,
      'An imported checkpoint requires import recovery',
    );
    const pending = await config.journal.pendingChange();
    if (base.head !== saved.commit && pending?.commit !== saved.commit)
      return resumeUpdatedImport(config, request, target, saved, base, pending);
    if (pending)
      saved = await resolvePending(
        config,
        request,
        target,
        saved,
        base,
        pending,
      );
  }
  assert.ok(
    base.tag === saved.tag && base.head === saved.commit,
    'Saved branch changed',
  );
  const snapshot = await readDrawing(config, target);
  assert.equal(snapshot.commit, saved.commit);
  if (saved.version === 2) await verifyImportSeed(config, saved, snapshot);
  else
    assert.equal(
      await readNotation(config, target.project, saved.seed),
      seedSource(saved.editable),
      'Original model changed',
    );
  const before = {
    ...snapshot,
    editable: saved.editable,
    originalNames: saved.originalNames,
  };
  if (config.structure) await verifyStructureBase(before, config.converter);
  else await verifyConversion(before, config.converter);
  if (saved.version === 2) await verifyStableBranch(target, base);
  return { target, base, before, seed: saved.seed, saved };
}

// Synthetic exercises can only request a fresh guarded target.
export function createExerciseTarget(config) {
  return newProject(api(config));
}

export function createDrawing(config) {
  return openDrawing(config);
}

export async function writeOnce(target, base, plan, journal, saved) {
  // Avoid a known stale POST. Only the original If-Match protects the gap
  // between this read and the actual write on the server.
  const current = await target.version();
  if (current.head !== base.head || current.tag !== base.tag) throw conflict();
  const pending =
    saved?.version === 2 ? await journal.beginChange(saved, plan) : undefined;
  const change = pending
    ? {
        ...plan.change,
        description: plan.change.description + receiptSuffix(pending),
      }
    : plan.change;
  try {
    const head = await target.post(change, base.tag);
    return { head, pending };
  } catch (error) {
    // Never adopt another writer's change simply because the text matches.
    if (
      pending &&
      (error instanceof BranchBusyError ||
        (error instanceof DrawingError && error.status === 412))
    )
      await journal.finishChange(pending);
    throw error;
  }
}

async function openDrawing(config, initialText, plan) {
  const request = api(config);
  const { journal } = config;
  if (journal || config.structure)
    assert.ok(
      config.converter,
      'Reopening or extending needs a verified converter',
    );
  let saved = await journal?.load();
  if (plan) assert.ok(!saved && plan.text === initialText);
  const importText = saved?.importText ?? plan?.text;
  const initial = saved
    ? await resumeDrawing(config, request, saved)
    : await startDrawing(config, request, initialText, plan);
  saved = initial.saved ?? saved;
  const { target, before, seed } = initial;
  let base = initial.base;
  async function remember(snapshot, pending) {
    if (!journal) return;
    const next = record(target, snapshot, base, seed, importText);
    await journal.save(next, saved, pending);
    saved = next;
  }
  if (!saved) await remember(before);
  const readHistory = historyReader(config, target);
  const resolution = config.structure &&
    saved && {
      ...(saved.version === 2
        ? {
            version: () => base,
            async verifyCurrent({ version }) {
              assert.equal(await journal.pendingChange(), undefined);
              assert.equal(base.head, version.head);
              assert.equal(base.tag, version.tag);
              await verifyStableBranch(target, version);
            },
            verifyReversal: (head, plan) =>
              verifyReversal(head, plan, config.converter),
            history: (head, signal, page) =>
              readHistory(saved, head, signal, page),
          }
        : {}),
      async inspect(previous, rejected, commit, original = base) {
        const version = await target.version();
        assert.equal(version.head, uuid(commit));
        if (saved.version === 2)
          assert.equal(await journal.pendingChange(), undefined);
        return inspectUpdates(
          config,
          request,
          target,
          previous,
          original,
          version,
          rejected,
        );
      },
      async adopt({ next, version }) {
        if (saved.version === 2)
          assert.equal(await journal.pendingChange(), undefined);
        await verifyStableBranch(target, version);
        const checkpoint = record(target, next, version, seed, importText);
        await journal.save(checkpoint, saved);
        base = version;
        saved = checkpoint;
      },
    };
  const session = drawingSession(
    before,
    async (plan, previous) => {
      const { head, pending } = await writeOnce(
        target,
        base,
        plan,
        journal,
        config.imports ? saved : undefined,
      );
      const after = await readDrawing(config, target);
      const history = await (
        await request(target.root + '/commits/' + head)
      ).json();
      assert.equal(after.commit, head);
      verifySuccessor(history, target, head, base.head);
      if (pending) verifyReceipt(history, pending);
      const next = config.structure
        ? await verifyStructureChange(previous, plan, after)
        : await verifyChange(previous, plan, after);
      const current = await target.version();
      assert.ok(current.head === head && current.tag !== base.tag);
      base = current;
      await remember(next, pending);
      if (pending) await journal.finishChange(pending);
      return next;
    },
    (snapshot, text) =>
      config.structure
        ? prepareStructure(snapshot, text, config.converter)
        : prepareChange(snapshot, text, config.converter),
    resolution,
  );
  return {
    ...(initial.previous
      ? withCheckpointReview(session, initial.previous, () =>
          resolution.adopt({ next: before, version: base }),
        )
      : session),
    name: target.name,
    canAppend: Boolean(config.converter),
    canExtend: Boolean(config.structure),
  };
}

async function modelSeed(config) {
  const { packageName, rootName } = config;
  if (packageName === undefined && rootName === undefined) return;
  assert.ok(
    config.library?.create && config.structure && config.converter,
    'Custom names require an explicit new structure project',
  );
  const text = emptyModel(packageName, rootName);
  const elements = await config.converter.compile(text);
  assert.equal(elements.length, 5);
  assert.equal(await config.converter.print(elements), text);
  return text;
}

// Reserve the local port and load the assets before creating a project.
// Until selection completes no request may fall back to the general reader.
export async function launchDrawing(config, port = 4181, directory) {
  if (config.imports)
    assert.ok(
      config.library &&
        config.structure &&
        config.converter &&
        !config.library.create,
      'Imports require a dedicated structure library',
    );
  const options = { ...config, preparing: true };
  const server = await createFlexoServer(options, directory);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  try {
    const seedText = await modelSeed(config);
    if (config.library) {
      assert.ok(config.structure && config.converter && !config.journal);
      options.drawings = await openLibrary({
        ...config.library,
        warn: (message) => {
          options.skipped = true;
          (config.library.warn ?? console.warn)(message);
        },
        allowEmpty: config.imports === true,
        recover: config.imports
          ? (journal) => recoverImport(config, journal)
          : undefined,
        open: (journal) => openDrawing({ ...config, journal }, seedText),
      });
      if (config.imports)
        options.importer = importSession({
          directory: config.library.directory,
          drawings: options.drawings,
          converter: config.converter,
          open: (journal, plan) =>
            openDrawing({ ...config, journal }, plan.text, plan),
        });
    } else options.drawing = await createDrawing(config);
    options.preparing = false;
    return server;
  } catch (error) {
    server.close();
    server.closeAllConnections();
    throw error;
  }
}

if (import.meta.main) {
  const imports = process.env.FLEXO_MODEL_IMPORT === '1';
  const config = {
    endpoint: 'http://127.0.0.1:8183',
    token: process.env.FLEXO_TOKEN,
    structure: process.env.FLEXO_DRAWING_STRUCTURE === '1',
    size: imports ? 100 : 25,
    viewDirectory:
      imports && process.env.FLEXO_SHARED_VIEWS === '1'
        ? new URL('../sandbox/drawing-views/', import.meta.url)
        : undefined,
    imports,
    packageName: process.env.FLEXO_MODEL_PACKAGE,
    rootName: process.env.FLEXO_MODEL_ROOT,
    library:
      process.env.FLEXO_DRAWING_LIBRARY === '1'
        ? { create: process.env.FLEXO_DRAWING_NEW }
        : undefined,
    journal:
      process.env.FLEXO_DRAWING_CONTINUE === '1' ? checkpoint() : undefined,
    converter:
      process.env.FLEXO_DRAWING_CONVERT === '1'
        ? configuredConverter()
        : undefined,
  };
  try {
    await launchDrawing(config);
    console.log(
      'Open http://127.0.0.1:4181/app for the local Flexo lab. Stop with Ctrl+C.',
    );
  } catch {
    if (config.library)
      console.error(
        'For new models choose distinct, valid package and root identifiers. Use an unused alias (a-z followed by a-z, digits or hyphens, max 24, demo reserved). Up to 8 aliases. If creation was interrupted check the server before trying again.',
      );
    console.error(
      'Cannot verify this drawing. Check the build, local port, conditional services, token and saved branch. For a separate new exercise omit FLEXO_DRAWING_CONTINUE.',
    );
    process.exitCode = 1;
  }
}
