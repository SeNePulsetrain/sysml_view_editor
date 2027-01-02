// Restricted client of the editor's loopback gateway. No server URLs, paths,
// credentials, graphs or conditional headers are supplied by a tool call.
import { validateHistory } from '../src/lib/workbench/entry/flexo-history.ts';
import { readLayoutKey } from '../src/lib/workbench/entry/shared-view.ts';
import { request } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import Type from 'typebox';
import { Compile } from 'typebox/compile';
import {
  inspectImport,
  validAlias,
} from '../src/lib/workbench/entry/import-source.ts';

export const uuid = Type.String({
  pattern: '^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$',
});
const id = Compile(uuid);
const list = Compile(
  Type.Array(Type.Object({ id: uuid, name: Type.String() }), {
    minItems: 1,
    maxItems: 9,
  }),
);
const receipt = Compile(
  Type.Object({ commit: uuid }, { additionalProperties: false }),
);
const snapshot = Compile(
  Type.Object({
    project: uuid,
    branch: uuid,
    commit: uuid,
    count: Type.Integer({ minimum: 1 }),
    pages: Type.Integer({ minimum: 1 }),
    text: Type.String({ maxLength: 3500 }),
    canExtend: Type.Literal(true),
    canHistory: Type.Literal(true),
  }),
);

export class LabError extends Error {}

export function requireLab(condition, message) {
  if (!condition) throw new LabError(message);
}

export const stale =
  'The branch or review changed. Read the model again and check the history before a fresh review.';
export const unknown =
  'The save outcome is uncertain. Writes are blocked. Do not retry. Inspect the server and checkpoint before starting a new session.';

async function readJson(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > 65536) throw new Error();
    chunks.push(chunk);
  }
  return JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
  );
}

function api(port) {
  const host = '127.0.0.1';
  return async (path, signal, data) => {
    const body = data && JSON.stringify(data);
    if (
      body &&
      Buffer.byteLength(body) > (path.includes('/views/') ? 32768 : 4096)
    )
      throw new Error();
    const timeout = AbortSignal.timeout(path === '/commit' ? 480000 : 240000);
    const response = await new Promise((resolve, reject) => {
      request(
        {
          host,
          port,
          path: '/flexo-api' + path,
          agent: false,
          method: body ? 'POST' : 'GET',
          headers: {
            'X-Flexo-Client': 'editor',
            Origin: 'http://' + host + ':' + port,
            'Content-Type': 'application/json',
          },
          signal: AbortSignal.any([signal, timeout]),
        },
        resolve,
      )
        .on('error', reject)
        .end(body);
    });
    try {
      const status = response.statusCode;
      if (status === 409 || status === 412) throw new LabError(stale);
      if (status === 422 && (path === '/review' || path === '/preview'))
        throw new LabError(
          'The gateway refused this change. Check the proposed edit.',
        );
      if (
        status !== 200 ||
        response.headers['content-type']?.split(';')[0] !== 'application/json'
      )
        throw new Error();
      return await readJson(response);
    } finally {
      response.destroy();
    }
  };
}

export function gateway(alias, port = 4181, access = 'read') {
  requireLab(
    ['read', 'preview', 'write'].includes(access) &&
      validAlias(alias) &&
      Number.isInteger(port) &&
      port > 0 &&
      port <= 65535,
    'Invalid lab configuration.',
  );
  const request = api(port);
  // Preview clients use the same validation without requesting a ticket.
  function send(path, signal, body) {
    if (body !== undefined)
      requireLab(
        access === 'write' || (access === 'preview' && path === '/preview'),
        'This action is disabled for this client.',
      );
    return request(path, signal, body);
  }
  let selected;

  async function resolve(signal) {
    if (selected) return selected;
    const projects = await send('/projects', signal);
    if (!list.Check(projects)) throw new Error();
    const matches = projects.filter((item) => item.name === alias);
    requireLab(
      matches.length === 1,
      'Open the configured synthetic import in the local gateway first.',
    );
    const project = matches[0].id;
    const path = '/projects/' + project + '/branches';
    const branches = await send(path, signal);
    if (!list.Check(branches) || branches.length !== 1) throw new Error();
    const branch = branches[0].id;
    selected = { project, branch, path: path + '/' + branch };
    return selected;
  }

  async function read(signal) {
    const { project, branch, path } = await resolve(signal);
    const data = await send(path + '/snapshot', signal);
    requireLab(
      snapshot.Check(data) &&
        data.project === project &&
        data.branch === branch &&
        !data.update,
      'The configured import is unavailable. Check the branch and any pending recovery in the editor.',
    );
    const parsed = inspectImport(data.text);
    if (!parsed.ok || parsed.text !== data.text) throw new Error();
    if (data.pages > data.count) throw new Error();
    return {
      project,
      branch,
      commit: data.commit,
      text: data.text,
      ...(data.canShareViews === true ? { canShareViews: true } : {}),
    };
  }

  let pages = [];
  async function history(base, signal, page = 1) {
    if (pages[0]?.commit !== base.commit) pages = [];
    requireLab(
      page === 1 || pages[page - 2]?.more,
      'Read earlier pages in sequence for this exact head.',
    );
    const path =
      selected.path + '/history' + (page === 1 ? '' : '?page=' + page);
    const newer = pages.slice(0, page - 1);
    const result = validateHistory(await send(path, signal), base, newer);
    // A short comparison can revisit page one after a writer has read
    // older pages. Preserve the verified path only for an identical page.
    if (page > pages.length) pages.push(result);
    else if (!isDeepStrictEqual(pages[page - 1], result)) {
      pages = [];
      throw new LabError(stale);
    }
    return result;
  }

  async function layout(key, signal, version, body) {
    const { project, branch, commit, owner, kind } = readLayoutKey(key);
    if (project !== selected.project || branch !== selected.branch)
      throw new Error();
    const path = selected.path + '/views/' + commit + '/' + owner + '/' + kind;
    if (version === undefined) return send(path, signal, body);
    if (!Number.isSafeInteger(version) || version < 1 || body)
      throw new Error();
    return send(path + '/' + version, signal);
  }

  async function inspect(base, text, edit, signal, preview, checks) {
    const { target, requireReversible } = checks;
    const { project, branch, commit } = base;
    const result = await send(preview ? '/preview' : '/review', signal, {
      project,
      branch,
      commit,
      text,
      ...(requireReversible ? { reversal: 'required' } : {}),
    });
    const expected = {
      project,
      branch,
      commit,
      ...edit,
      ...(requireReversible ? { reversible: true } : {}),
    };
    requireLab(
      (preview
        ? result && !Object.hasOwn(result, 'ticket')
        : id.Check(result?.ticket)) &&
        id.Check(result?.element) &&
        Object.entries(expected).every(([key, value]) => result[key] === value),
      'The gateway review did not match the requested change.',
    );
    requireLab(
      !target || result.element === target,
      'The review refers to a different element.',
    );
    return { ticket: result.ticket, element: result.element };
  }

  async function review(
    base,
    text,
    edit,
    signal,
    { target, proposal, previewOnly = false, requireReversible = false } = {},
  ) {
    const checks = { target, requireReversible };
    // Check an untrusted target before reserving a shared ticket. The
    // ticketed review must independently verify the same base and element.
    if (proposal && target && access === 'write') {
      await inspect(base, text, edit, signal, true, checks);
      signal.throwIfAborted();
    }
    return inspect(
      base,
      text,
      edit,
      signal,
      access === 'preview' || previewOnly,
      checks,
    );
  }

  async function save(ticket, signal) {
    const result = await send('/commit', signal, { ticket });
    if (!receipt.Check(result)) throw new Error();
    return result.commit;
  }
  return { read, history, review, save, layout };
}
