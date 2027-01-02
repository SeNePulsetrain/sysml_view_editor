// Every launch creates one new synthetic project on the guarded loopback
// lab. No existing project, model text or URL can be supplied.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { createWiringTools } from './flexo-reconnect.mjs';
import { nativeConverter } from './flexo-convert.mjs';
import { serveStdio } from './flexo-mcp.mjs';

async function exercise(tools) {
  const input = new PassThrough(),
    output = new PassThrough();
  const lines = createInterface({ input: output })[Symbol.asyncIterator]();
  const done = serveStdio(tools, input, output);
  let next = 0;
  async function call(name, args = {}, failure = false) {
    const id = ++next;
    const params = {
      name,
      arguments: args,
      _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    };
    input.write(
      JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', id, params }) +
        '\n',
    );
    const reply = JSON.parse((await lines.next()).value);
    assert.equal(reply.id, id);
    assert.doesNotMatch(JSON.stringify(reply), /Bearer |"ticket"|FlexoToken/);
    assert.equal(Boolean(reply.result.isError), failure);
    return reply.result.structuredContent;
  }
  try {
    const initial = await call('read_wiring');
    const { commit: base, element, original, replacement } = initial;
    const request = { base, element, from: original, to: replacement };
    assert.equal(initial.target, original);
    assert.equal(
      tools.accepts('commit_reconnect', { base, review: randomUUID() }),
      false,
    );
    assert.equal(
      tools.accepts('review_reconnect', { ...request, text: initial.text }),
      false,
    );
    await call('review_reconnect', { ...request, element: randomUUID() }, true);
    const first = await call('review_reconnect', request);
    assert.equal(first.before, initial.text);
    assert.equal(
      first.after,
      initial.text.replace(' to ' + original + ';', ' to ' + replacement + ';'),
    );
    assert.deepEqual(await call('read_wiring'), initial);
    console.log(
      'PASS verified both connection endpoints and reviewed a single target change without writing',
    );
    const approve = ({ base, review }) => ({ base, review, confirm: true });
    const saved = await call('commit_reconnect', approve(first));
    assert.equal(saved.parent, base);
    assert.equal(saved.element, element);
    assert.equal(saved.target, replacement);
    assert.equal(saved.text, first.after);
    await call('commit_reconnect', approve(first), true);
    await call('review_reconnect', request, true);
    const reversal = { base: saved.commit, commit: saved.commit, element };
    await call('review_reconnect_revert', { ...reversal, commit: base }, true);
    console.log(
      'PASS direct successor verified, stale review and wrong reversal rejected',
    );
    const undo = await call('review_reconnect_revert', reversal);
    assert.equal(undo.before, first.after);
    assert.equal(undo.after, initial.text);
    assert.deepEqual(await call('read_wiring'), savedWithoutParent(saved));
    const restored = await call('commit_reconnect', approve(undo));
    assert.notEqual(restored.commit, base);
    assert.equal(restored.parent, saved.commit);
    assert.deepEqual(savedWithoutParent(restored), {
      ...initial,
      commit: restored.commit,
    });
    assert.deepEqual(await call('read_wiring'), savedWithoutParent(restored));
    await call('commit_reconnect', approve(first), true);
    console.log(
      'PASS separately approved compensation restores all 34 elements in a new revision',
    );
  } finally {
    input.end();
    await done;
    output.end();
  }
}

function savedWithoutParent(saved) {
  const result = { ...saved };
  delete result.parent;
  return result;
}

const [create, mode, ...extra] = process.argv.slice(2);
assert.ok(
  create === '--create-synthetic-project' &&
    [0, 7].includes(extra.length) &&
    ['--stdio', '--approve-test-and-reversal'].includes(mode) &&
    process.env.FLEXO_TOKEN,
  'Requires the isolated conditional lab, FLEXO_TOKEN and --create-synthetic-project --stdio or --approve-test-and-reversal.',
);
const tools = await createWiringTools(
  { endpoint: 'http://127.0.0.1:8183', token: process.env.FLEXO_TOKEN },
  nativeConverter,
  extra.length
    ? extra
    : ['Wiring', 'Canvas', 'Dot', 'wire', 'left', 'right', 'spare'],
);
if (mode === '--stdio') await serveStdio(tools);
else await exercise(tools);
