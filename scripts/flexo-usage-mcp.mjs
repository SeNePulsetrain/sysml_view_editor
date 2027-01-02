// Separate process for the optional read-only gateway. No import alias,
// credentials, URLs or access flags are accepted from the caller.
import { get } from 'node:http';
import Type from 'typebox';
import { Compile } from 'typebox/compile';
import { readLocations } from './flexo-library-location.mjs';
import { readUsageReport } from '../src/lib/workspace/project/usage-report.ts';
import { LabError, uuid } from './flexo-mcp-gateway.mjs';
import { serveStdio } from './flexo-mcp.mjs';

const pair = Compile(Type.Tuple([uuid, uuid]));
const tools = [
  {
    name: 'inspect_project_usage',
    description:
      'Check exact project and library revisions for the configured branch at base. Returns revision IDs and diagnostic counts.',
    inputSchema: Type.Object({ base: uuid }, { additionalProperties: false }),
  },
  {
    name: 'preview_library_change',
    description:
      'Simulate moving one directly used library from its pinned commit to a different commit at base. Compare current and candidate diagnostics and affected projects. No changes are saved.',
    inputSchema: Type.Object(
      { base: uuid, library: uuid, from: uuid, to: uuid },
      { additionalProperties: false },
    ),
  },
  {
    name: 'locate_library_element',
    description:
      'Find exact element UUID matches in the root and its pinned libraries at base. Returns one shortest revision path per matching project. Multiple matches are ambiguous. Does not resolve names or prove ownership.',
    inputSchema: Type.Object(
      { base: uuid, element: uuid },
      { additionalProperties: false },
    ),
  },
  {
    name: 'resolve_library_type',
    description:
      'Resolve one root PartUsage UUID at base to its explicit imported PartDefinition using the toolkit. Returns the verified declaration UUID and pinned path. Ambiguous or unverified links fail.',
    inputSchema: Type.Object(
      { base: uuid, element: uuid },
      { additionalProperties: false },
    ),
  },
].map((tool) => ({
  ...tool,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
}));
const schemas = new Map(
  tools.map((tool) => [tool.name, Compile(tool.inputSchema)]),
);

async function fetchReport(ids, port, signal) {
  const [project, branch, ...pins] = ids;
  const path =
    '/flexo-api/projects/' +
    project +
    '/branches/' +
    branch +
    '/usage/' +
    (pins.length === 2 || pins[2] === 'typing'
      ? pins[0] +
        '/elements/' +
        pins[1] +
        (pins[2] === 'typing' ? '/typing' : '')
      : pins.join('/'));
  const response = await new Promise((resolve, reject) => {
    get(
      {
        host: '127.0.0.1',
        port,
        path,
        agent: false,
        headers: { 'X-Flexo-Client': 'editor' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(130_000)]),
      },
      resolve,
    ).on('error', reject);
  });
  try {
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
    const data = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
    );
    return ids.length === 4 || ids.length === 5
      ? readLocations(data, ids)
      : readUsageReport(data, ids);
  } finally {
    response.destroy();
  }
}

export async function serveUsageMcp(args, input, output, port = 4180) {
  if (!pair.Check(args) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error();
  const [project, branch] = args;
  const client = {
    serverName: 'flexo-project-usage',
    tools,
    accepts(name, args) {
      if (!schemas.get(name)?.Check(args)) return false;
      return (
        name !== 'preview_library_change' ||
        (args.library.toLowerCase() !== project.toLowerCase() &&
          args.from.toLowerCase() !== args.to.toLowerCase())
      );
    },
    async invoke(name, { base, library, from, to, element }, signal) {
      const ids = [project, branch, base];
      if (name === 'preview_library_change') ids.push(library, from, to);
      if (name === 'locate_library_element') ids.push(element);
      if (name === 'resolve_library_type') ids.push(element, 'typing');
      try {
        return await fetchReport(ids, port, signal);
      } catch {
        throw new LabError(
          'Could not verify the library report. Check the local gateway and requested revisions.',
        );
      }
    },
  };
  return serveStdio(client, input, output);
}

if (import.meta.main) {
  try {
    await serveUsageMcp(process.argv.slice(2));
  } catch {
    console.error(
      'Use node scripts/flexo-usage-mcp.mjs <project-uuid> <branch-uuid> with the read-only local gateway on port 4180.',
    );
    process.exitCode = 1;
  }
}
