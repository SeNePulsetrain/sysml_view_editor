// Separate opt-in client. A proposal only enters the local review queue.
// Human approval and any Flexo commit stay outside this process.
import { request } from 'node:http';
import Type from 'typebox';
import { Compile } from 'typebox/compile';
import { LabError } from './flexo-mcp-gateway.mjs';
import { serveStdio } from './flexo-mcp.mjs';
import { checkProposal } from './flexo-proposal-impact.mjs';

const id = Type.String({
  pattern: '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$',
  maxLength: 36,
});
const object = (fields) => Type.Object(fields, { additionalProperties: false });
const pair = Compile(Type.Tuple([id, id]));
const target = { project: id, branch: id };
const change = { base: id, library: id, from: id, to: id };
const state = Compile(
  object({
    ...target,
    base: id,
    pins: Type.Array(object({ library: id, commit: id }), { maxItems: 19 }),
  }),
);
const proposal = Compile(
  object({
    ...target,
    ...change,
    id,
    report: Type.Unknown(),
    impact: Type.Unknown(),
  }),
);
const tools = [
  {
    name: 'library_state',
    description:
      'Read the current commit and directly pinned library revisions for the configured project and branch.',
    inputSchema: object({}),
  },
  {
    name: 'propose_library_change',
    description:
      'Propose changing a direct library from its pinned commit to a different commit at base. Returns verified diagnostics and view impact for human review. Does not approve or save.',
    inputSchema: object(change),
  },
  {
    name: 'rebase_library_proposal',
    description:
      'Recheck a library proposal by ID, original base (previous), new base and exact library pins. Returns a new proposal ID requiring human review. Does not approve or save.',
    inputSchema: object({ id, previous: id, ...change }),
  },
].map((tool) => ({
  ...tool,
  annotations: {
    readOnlyHint: tool.name === 'library_state',
    destructiveHint: false,
    openWorldHint: false,
  },
}));
const schemas = new Map(
  tools.map((tool) => [tool.name, Compile(tool.inputSchema)]),
);

function verifiedState(data, { project, branch }) {
  if (!state.Check(data) || data.project !== project || data.branch !== branch)
    throw new Error();
  const projects = new Set(data.pins.map((pin) => pin.library));
  if (projects.has(project) || projects.size !== data.pins.length)
    throw new Error();
  return data;
}

function verifiedProposal(
  data,
  { project, branch, base, library, from, to, id: previousId },
) {
  const expected = { project, branch, base, library, from, to };
  if (
    !proposal.Check(data) ||
    data.id === previousId ||
    Object.entries(expected).some(([key, value]) => data[key] !== value)
  )
    throw new Error();
  return {
    ...expected,
    id: data.id,
    ...checkProposal(data, [project, branch, base, library, from, to]),
  };
}

function send(port, name, args, signal, authorization) {
  const reading = name === 'library_state';
  const route = reading
    ? 'state?' + new URLSearchParams(args)
    : name === 'propose_library_change'
      ? 'propose'
      : 'rebase';
  const headers = { 'X-Flexo-Client': 'editor' };
  if (authorization) headers.Authorization = authorization;
  if (!reading) {
    headers.Origin = 'http://127.0.0.1:' + port;
    headers['Content-Type'] = 'application/json';
  }
  return new Promise((resolve, reject) => {
    request(
      {
        host: '127.0.0.1',
        port,
        agent: false,
        method: reading ? 'GET' : 'POST',
        path: '/flexo-api/library/' + route,
        headers,
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(reading ? 130_000 : 310_000),
        ]),
      },
      resolve,
    )
      .on('error', reject)
      .end(reading ? undefined : JSON.stringify(args));
  });
}

async function readJson(response) {
  if (
    response.statusCode !== 200 ||
    !/^application\/json(?:;\s*charset=utf-8)?$/i.test(
      response.headers['content-type'] ?? '',
    )
  )
    throw new Error();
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

function failure(status) {
  if (status === 409)
    return 'The branch, pin or proposal changed. Read the current library state and check pending proposals.';
  if (status === 422)
    return 'The gateway declined this proposal. Check the selected library and both revisions.';
  return 'Could not verify the local gateway response. Check the library state and pending proposals before another attempt.';
}

export async function serveProposalMcp(
  args,
  input,
  output,
  port = 4182,
  account,
) {
  if (!pair.Check(args) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error();
  const [project, branch] = args;
  if (
    account !== undefined &&
    !/^[a-z][a-z0-9_-]{0,47}:[A-Za-z0-9_-]{43}$/.test(account)
  )
    throw new Error('Invalid proposal account.');
  const authorization = account
    ? 'Basic ' + Buffer.from(account).toString('base64')
    : undefined;
  return serveStdio(
    {
      serverName: 'flexo-library-proposals',
      tools,
      accepts(name, params) {
        if (!schemas.get(name)?.Check(params)) return false;
        return (
          name === 'library_state' ||
          (params.library !== project &&
            params.from !== params.to &&
            params.previous !== params.base)
        );
      },
      async invoke(name, params, signal) {
        const ids = { project, branch, ...params };
        let response;
        try {
          response = await send(port, name, ids, signal, authorization);
          const data = await readJson(response);
          return name === 'library_state'
            ? verifiedState(data, ids)
            : verifiedProposal(data, ids);
        } catch {
          throw new LabError(failure(response?.statusCode));
        } finally {
          response?.destroy();
        }
      },
    },
    input,
    output,
  );
}

if (import.meta.main) {
  try {
    await serveProposalMcp(
      process.argv.slice(2),
      undefined,
      undefined,
      4182,
      process.env.FLEXO_PROPOSAL_ACCOUNT,
    );
  } catch {
    console.error(
      'Use node scripts/flexo-proposal-mcp.mjs <project-uuid> <branch-uuid> with the local proposal gateway on port 4182.',
    );
    process.exitCode = 1;
  }
}
