// Start the controlled import gateway first. Use one process per client.
// node scripts/flexo-mcp.mjs orchard-demo [--review-only | --allow-writes] [--enable-views]
import { once } from 'node:events';
import { labTools } from './flexo-mcp-tools.mjs';
import { LabError } from './flexo-mcp-gateway.mjs';

const modern = '2026-07-28';
const legacy = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const capabilities = { tools: {} };
const protocolKey = 'io.modelcontextprotocol/protocolVersion';
const object = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const maxLine = 16384;
const decoder = new TextDecoder('utf-8', { fatal: true });

// An oversized message cannot turn its suffix into a second request.
async function* lines(input) {
  let chunks = [],
    size = 0;
  for await (const chunk of input) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      size += end - start;
      if (size <= maxLine) chunks.push(chunk.subarray(start, end));
      if (newline === -1) break;
      if (size) yield size <= maxLine ? Buffer.concat(chunks) : null;
      chunks = [];
      size = 0;
      start = end + 1;
    }
  }
}

function request(line) {
  try {
    if (line) return JSON.parse(decoder.decode(line));
  } catch {
    // Invalid UTF-8 and invalid JSON are both parse errors.
  }
}

function failure(id, code, message, data) {
  return { jsonrpc: '2.0', id, error: { code, message, data } };
}

function validateProtocol(id, version, meta) {
  if (version === undefined) return;
  if (typeof version !== 'string' || version.length > 64)
    return failure(id, -32602, 'Invalid params');
  if (version !== modern)
    return failure(id, -32022, 'Unsupported protocol version', {
      supported: [modern],
      requested: version,
    });
  if (!object(meta['io.modelcontextprotocol/clientCapabilities']))
    return failure(id, -32602, 'Invalid params');
}

function discover() {
  return {
    supportedVersions: [modern],
    capabilities,
    ttlMs: 0,
    cacheScope: 'private',
  };
}

function toolError(message) {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

async function execute(tools, name, args, signal) {
  try {
    const { png, ...data } = await tools.invoke(name, args, signal);
    const content = [{ type: 'text', text: JSON.stringify(data) }];
    if (png)
      content.push({
        type: 'image',
        mimeType: 'image/png',
        data: png.toString('base64'),
      });
    return { content, structuredContent: data };
  } catch (error) {
    return toolError(
      error instanceof LabError
        ? error.message
        : 'Could not verify the local Flexo response. Check the gateway and import.',
    );
  }
}

function connection(tools, send) {
  const serverInfo = {
    name: tools.serverName ?? 'flexo-import-lab',
    version: '0.1.0',
  };
  let phase = 'new';
  let active;
  function notify({ method, params }) {
    if (method === 'notifications/initialized' && phase === 'waiting')
      phase = 'ready';
    if (
      method === 'notifications/cancelled' &&
      active &&
      params?.requestId === active.id
    )
      active.controller.abort();
  }
  function begin(id, params, result) {
    const { name, arguments: args = {} } = params;
    if (
      !tools.accepts(name, args) ||
      Object.keys(params).some(
        (k) => !['name', 'arguments', '_meta'].includes(k),
      )
    )
      return failure(id, -32602, 'Invalid params');
    if (active)
      return result(
        toolError('Another tool call is in progress. Wait for its result.'),
      );
    const controller = new AbortController();
    const { signal } = controller;
    active = { id, controller };
    active.done = execute(tools, name, args, signal).then((response) => {
      active = undefined;
      if (!signal.aborted) send(result(response));
    });
  }

  function initialize(id, params, result) {
    if (
      typeof params.protocolVersion !== 'string' ||
      !object(params.capabilities) ||
      !object(params.clientInfo)
    )
      return failure(id, -32602, 'Invalid params');
    phase = 'waiting';
    const protocolVersion = legacy.includes(params.protocolVersion)
      ? params.protocolVersion
      : legacy[0];
    return result({ protocolVersion, capabilities, serverInfo });
  }
  function dispatch({ id, method, params = {} }) {
    const invalid = () => failure(id, -32602, 'Invalid params');
    if (!object(params)) return invalid();
    const version = params._meta?.[protocolKey];
    const error = validateProtocol(id, version, params._meta);
    if (error) return error;
    function result(value) {
      return {
        jsonrpc: '2.0',
        id,
        result: version
          ? {
              ...value,
              resultType: 'complete',
              _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
            }
          : value,
      };
    }
    if (method === 'initialize' && !version && phase === 'new')
      return initialize(id, params, result);
    if (method === 'ping') return result({});
    if (!version && phase !== 'ready')
      return failure(id, -32002, 'Initialize first');
    if (method === 'server/discover' && version) return result(discover());
    if (method === 'tools/list')
      return result({
        tools: tools.tools,
        ...(version ? { ttlMs: 0, cacheScope: 'private' } : {}),
      });
    if (method !== 'tools/call') return failure(id, -32601, 'Method not found');
    return begin(id, params, result);
  }

  return {
    receive(message) {
      if (message === undefined) return failure(null, -32700, 'Parse error');
      if (
        !object(message) ||
        message.jsonrpc !== '2.0' ||
        typeof message.method !== 'string'
      )
        return failure(null, -32600, 'Invalid request');
      if (!Object.hasOwn(message, 'id')) return notify(message);
      const { id } = message;
      if (
        !Number.isSafeInteger(id) &&
        !(typeof id === 'string' && id.length <= 128)
      )
        return failure(null, -32600, 'Invalid request');
      if (active?.id === id)
        return failure(id, -32600, 'Request ID already in use');
      return dispatch(message);
    },
    finish: () => active?.done,
  };
}

export async function serveFlexoMcp(config, input, output) {
  return serveStdio(labTools(config), input, output);
}

export async function serveStdio(
  tools,
  input = process.stdin,
  output = process.stdout,
) {
  const send = (message) => output.write(JSON.stringify(message) + '\n');
  const rpc = connection(tools, send);
  for await (const line of lines(input)) {
    const reply = rpc.receive(request(line));
    if (reply) send(reply);
    if (output.writableNeedDrain) await once(output, 'drain');
  }
  await rpc.finish();
}

if (import.meta.main) {
  const [alias, ...flags] = process.argv.slice(2);
  try {
    if (
      flags.length !== new Set(flags).size ||
      flags.some(
        (flag) =>
          !['--allow-writes', '--review-only', '--enable-views'].includes(flag),
      ) ||
      (flags.includes('--allow-writes') && flags.includes('--review-only'))
    )
      throw new Error();
    await serveFlexoMcp({
      alias,
      writable: flags.includes('--allow-writes'),
      reviewOnly: flags.includes('--review-only'),
      views: flags.includes('--enable-views'),
    });
  } catch {
    console.error(
      'Use node scripts/flexo-mcp.mjs <synthetic-import-alias> [--review-only | --allow-writes] [--enable-views] with the local gateway on port 4181.',
    );
    process.exitCode = 1;
  }
}
