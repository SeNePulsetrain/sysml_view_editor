// One conditional change to an existing ProjectUsage. The opt-in gateway
// checks semantic compatibility and requires the atomic Layer 1 deployment.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { branchVersion, uuid } from './flexo-drawing.mjs';
import { BranchBusyError, DrawingError } from './flexo-errors.mjs';
import { readCommit, readCommitInfo } from './flexo-reader.mjs';

export class PinOutcomeUnknown extends DrawingError {
  constructor() {
    super(
      502,
      'The library change may have been saved. Do not retry. Inspect the branch and its history.',
    );
  }
}
const declined = () =>
  new DrawingError(
    422,
    'Cannot verify this library change. No commit was sent.',
  );
const stale = () =>
  new DrawingError(
    412,
    'The branch or pin changed. Reopen it before reviewing another change.',
  );
function check(ok) {
  if (!ok) throw new Error();
}
function canonical(id) {
  check(uuid(id).toLowerCase() === id);
  return id;
}
const ref = (id) => ({ '@id': id });
const payload = (library, commit) => ({
  '@type': 'ProjectUsage',
  usedProject: ref(library),
  usedCommit: ref(commit),
});

async function beforeWrite(task) {
  try {
    return await task();
  } catch (error) {
    if (error instanceof DrawingError && error.status === 412) throw stale();
    throw declined();
  }
}

export function validPinEndpoint(endpoint) {
  return (
    typeof endpoint === 'string' &&
    /^https?:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(endpoint) &&
    URL.canParse(endpoint)
  );
}

function settings({ endpoint, token, size, signal }, ids) {
  check(validPinEndpoint(endpoint));
  check(typeof token === 'string' && /^[!-~]+$/.test(token));
  check(Array.isArray(ids) && ids.length === 6);
  const [project, branch, base, library, from, to] = [...ids].map(canonical);
  check(project !== library && from !== to);
  return {
    options: { endpoint, token, size, signal },
    project,
    branch,
    base,
    library,
    from,
    to,
  };
}

function send({ endpoint, token, signal }, path, body, tag) {
  check((body === undefined) === (tag === undefined));
  return fetch(new URL(path, endpoint), {
    method: body === undefined ? 'GET' : 'POST',
    redirect: 'error',
    signal: signal ?? AbortSignal.timeout(30_000),
    headers: {
      Accept: 'application/json',
      Authorization: 'Bearer ' + token,
      ...(tag ? { 'Content-Type': 'application/json', 'If-Match': tag } : {}),
    },
    body,
  });
}
async function metadata(response) {
  if (
    ![200, 201].includes(response.status) ||
    response.headers.get('content-type')?.split(';')[0] !== 'application/json'
  ) {
    await response.body?.cancel();
    throw new Error();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    check(size <= 65536);
    chunks.push(chunk);
  }
  return JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
  );
}

async function branchState(options, project, branch) {
  const response = await send(
    options,
    '/projects/' + project + '/branches/' + branch,
  );
  const item = await metadata(response);
  const tag = branchVersion(response);
  check(
    response.status === 200 &&
      item['@type'] === 'Branch' &&
      item['@id'] === branch &&
      item.owningProject?.['@id'] === project,
  );
  const head = canonical(item.head?.['@id']);
  if (Object.hasOwn(item, 'referencedCommit'))
    check(item.referencedCommit?.['@id'] === head);
  return { head, tag };
}
async function version(options, project, branch, expected) {
  const { head, tag } = await branchState(options, project, branch);
  if (head !== expected) throw stale();
  return tag;
}
async function commitInfo(options, project, id) {
  const data = await readCommitInfo(options, project, id);
  check(
    data['@type'] === 'Commit' &&
      data['@id'] === id &&
      data.owningProject?.['@id'] === project,
  );
  return data;
}

function elements(snapshot) {
  return new Map(snapshot.elements.map((item) => [item['@id'], item]));
}

export function canonicalUsages(items) {
  const usages = new Map();
  for (const item of items) {
    if (item['@type'] !== 'ProjectUsage') continue;
    const project = canonical(item.usedProject?.['@id']);
    const commit = canonical(item.usedCommit?.['@id']);
    const usage = canonical(item['@id']);
    // Replacing an unrecognized payload would silently discard metadata.
    check(
      !usages.has(project) &&
        isDeepStrictEqual(item, { ...ref(usage), ...payload(project, commit) }),
    );
    usages.set(project, item);
  }
  return usages;
}

function expectedChange(before, library, from, to) {
  const expected = elements(before);
  const usages = canonicalUsages(before.elements);
  const current = usages.get(library);
  check(current?.usedCommit['@id'] === from);
  const usage = current['@id'];
  expected.set(usage, { ...ref(usage), ...payload(library, to) });
  return { usage, expected };
}

async function verifySaved(options, receipt, description, plan) {
  const { project, base } = plan;
  const commit = canonical(receipt['@id']);
  check(
    commit !== base &&
      receipt['@type'] === 'Commit' &&
      receipt.owningProject?.['@id'] === project &&
      receipt.description === description,
  );
  // Flexo can omit the predecessor in the initial response. A separate
  // commit read must identify the exact parent and our unique description.
  if (receipt.previousCommit != null)
    check(receipt.previousCommit['@id'] === base);
  return verifySuccessor(options, commit, description, plan);
}

async function verifySuccessor(options, commit, description, plan) {
  const { project, branch, base, tag, text, expected } = plan;
  const info = await commitInfo(options, project, commit);
  check(
    info.previousCommit?.['@id'] === base && info.description === description,
  );
  const after = await readCommit(options, project, commit);
  check(after.text === text && isDeepStrictEqual(elements(after), expected));
  check((await version(options, project, branch, commit)) !== tag);
  return { commit };
}

// A broken connection can lose a successful reply. Only accept the exact
// successor with our unique marker and a verified snapshot. Never resend.
async function reconcile(plan, description) {
  try {
    const options = { ...plan.options, signal: AbortSignal.timeout(45_000) };
    const { head, tag } = await branchState(options, plan.project, plan.branch);
    check(head !== plan.base && tag !== plan.tag);
    return await verifySuccessor(options, head, description, plan);
  } catch {
    throw new PinOutcomeUnknown();
  }
}

// Reconstruct the expected mutation exclusively from the reviewed parent.
// A restarted team launcher can verify a completed send but cannot resend.
export async function recoverPin(options, ids, { usage, tag, marker }) {
  const plan = settings(options, ids);
  const { project, base, library, from, to } = plan;
  canonical(marker);
  check(typeof tag === 'string' && tag.length > 0);
  const read = { ...plan.options, signal: AbortSignal.timeout(45000) };
  await commitInfo(read, project, base);
  const before = await readCommit(read, project, base);
  const expected = expectedChange(before, library, from, to);
  check(usage === expected.usage);
  return reconcile(
    { ...plan, ...expected, tag, text: before.text },
    saveDescription(marker),
  );
}

const saveDescription = (marker) =>
  'Select a library version [save ' + canonical(marker) + ']';

async function publish(plan, marker) {
  const { project, branch, library, to, usage, tag } = plan;
  const description = saveDescription(marker);
  const body = JSON.stringify({
    '@type': 'Commit',
    description,
    change: [
      {
        '@type': 'DataVersion',
        identity: ref(usage),
        payload: payload(library, to),
      },
    ],
  });
  // Once sent, browser cancellation must not interrupt verification.
  if (plan.options.signal?.aborted) throw declined();
  const options = { ...plan.options, signal: AbortSignal.timeout(120_000) };
  let response;
  try {
    response = await send(
      options,
      '/projects/' + project + '/commits?branchId=' + branch,
      body,
      tag,
    );
  } catch {
    return reconcile(plan, description);
  }
  // Only the conditional POST itself proves this particular attempt failed.
  if (response.status === 409 || response.status === 412) {
    await response.body?.cancel().catch(() => {});
    throw response.status === 409 ? new BranchBusyError() : stale();
  }
  let receipt;
  try {
    receipt = await metadata(response);
  } catch {
    if ([200, 201].includes(response.status) || response.status >= 500)
      return reconcile(plan, description);
    throw new PinOutcomeUnknown();
  }
  try {
    return await verifySaved(options, receipt, description, plan);
  } catch {
    throw new PinOutcomeUnknown();
  }
}

export function preparePin(options, ids) {
  return beforeWrite(async () => {
    const plan = settings(options, ids);
    const { project, branch, base, library, from, to } = plan;
    const read = plan.options;
    read.signal?.throwIfAborted();
    await commitInfo(read, project, base);
    const before = await readCommit(read, project, base);
    const { usage, expected } = expectedChange(before, library, from, to);
    await commitInfo(read, library, from);
    await commitInfo(read, library, to);
    const tag = await version(read, project, branch, base);
    let consumed = false;
    async function save(marker = randomUUID()) {
      if (consumed) throw stale();
      consumed = true;
      await beforeWrite(async () => {
        read.signal?.throwIfAborted();
        if ((await version(read, project, branch, base)) !== tag) throw stale();
        read.signal?.throwIfAborted();
      });
      return publish(
        { ...plan, usage, tag, text: before.text, expected },
        marker,
      );
    }
    return Object.freeze({ usage, tag, save });
  });
}
