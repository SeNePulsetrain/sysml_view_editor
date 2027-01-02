// Opt-in exercise on one newly created disposable project. The tool
// arguments can neither choose the server nor supply source or API payloads.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Type from 'typebox';
import { Compile } from 'typebox/compile';
import { commitData } from './flexo-drawing.mjs';
import { listProjects, readCommit, readCommitInfo } from './flexo-reader.mjs';
import { verifyProjection, idMap } from './flexo-structure-identity.mjs';
import { verifySuccessor } from './flexo-save-recovery.mjs';
import {
  createExerciseTarget,
  drawingSession,
  verifyFirstCommit,
  writeOnce,
} from './serve-drawing.mjs';
import { requireLab, stale, uuid } from './flexo-mcp-gateway.mjs';
import { wiringPair } from './flexo-reconnect-graph.mjs';

function definition(name, description, fields) {
  return {
    name,
    description,
    inputSchema: Type.Object(fields, { additionalProperties: false }),
    annotations: {
      readOnlyHint: name === 'read_wiring',
      destructiveHint: name === 'commit_reconnect',
      openWorldHint: false,
    },
  };
}
function definitions({ owner, name, original, replacement }) {
  return [
    definition(
      'read_wiring',
      'Read the disposable connection and verified current revision.',
      {},
    ),
    definition(
      'review_reconnect',
      'Review changing the second end of ' +
        owner +
        '::' +
        name +
        ' from ' +
        original +
        ' to ' +
        replacement +
        '.',
      {
        base: uuid,
        element: uuid,
        from: Type.Literal(original),
        to: Type.Literal(replacement),
      },
    ),
    definition(
      'review_reconnect_revert',
      'Review restoring the last verified connection change as a new commit.',
      { base: uuid, commit: uuid, element: uuid },
    ),
    definition(
      'commit_reconnect',
      'Only after explicit approval of the exact review and base, save once. Never retry a lost result.',
      { base: uuid, review: uuid, confirm: Type.Literal(true) },
    ),
  ];
}

async function checked(config, target, commit, expected, last) {
  const { project, branch } = target;
  const snapshot = await readCommit(config, project, commit);
  verifyProjection(snapshot, expected);
  const version = await target.version();
  assert.ok(version.head === commit && version.tag !== last.tag);
  return { version, model: { ...snapshot, branch, editable: snapshot.text } };
}

function planFor(pair, before, text) {
  const from =
    before.text === pair.original.notation ? 'original' : 'replacement';
  const to = from === 'original' ? 'replacement' : 'original';
  verifyProjection(before, pair[from]);
  assert.equal(text, pair[to].notation);
  const elements = idMap(pair[to].elements);
  const change = commitData(
    'Reconnect ' +
      pair.names.name +
      ' to ' +
      pair.names[to] +
      ' [save ' +
      randomUUID() +
      ']',
    pair.changed.map((id) => elements.get(id)),
  );
  return {
    kind: 'reconnect',
    owner: pair.names.owner,
    element: pair.element,
    text,
    from,
    to,
    change,
  };
}

export async function createWiringTools(config, converter, inputs) {
  const pair = await wiringPair(converter, inputs);
  const existing = await listProjects(config);
  const target = await createExerciseTarget(config);
  const { project, branch } = target;
  assert.ok(
    !existing.some((item) => item.id.toLowerCase() === project.toLowerCase()),
  );
  const initial = await target.version();
  const seed = await target.post(pair.original.notation, initial.tag);
  verifyFirstCommit(
    await readCommitInfo(config, project, seed),
    project,
    seed,
    initial.head,
  );
  let current = await checked(config, target, seed, pair.original, initial);
  const session = drawingSession(
    current.model,
    async (plan, before) => {
      const { head } = await writeOnce(target, current.version, plan);
      const info = await readCommitInfo(config, project, head);
      verifySuccessor(info, target, head, before.commit);
      assert.equal(info.description, plan.change.description);
      current = await checked(
        config,
        target,
        head,
        pair[plan.to],
        current.version,
      );
      return current.model;
    },
    async (before, text) => planFor(pair, before, text),
  );
  async function read() {
    const snapshot = current;
    assert.deepEqual(await target.version(), snapshot.version);
    assert.equal(current, snapshot);
    const { commit, text } = snapshot.model;
    return {
      project,
      branch,
      commit,
      text,
      element: pair.element,
      ...pair.names,
      target:
        text === pair.original.notation
          ? pair.names.original
          : pair.names.replacement,
    };
  }
  return reconnectTools(session, pair, read);
}

function reconnectTools(session, pair, read) {
  const tools = definitions(pair.names);
  const schemas = new Map(
    tools.map((tool) => [tool.name, Compile(tool.inputSchema)]),
  );
  let pending;
  const accepts = (name, args) => schemas.get(name)?.Check(args) === true;
  return {
    serverName: 'flexo-wiring-lab',
    tools,
    accepts,
    async invoke(name, args, signal) {
      requireLab(accepts(name, args), 'Invalid wiring operation.');
      const state = await read();
      signal.throwIfAborted();
      if (name === 'read_wiring') return state;
      const {
        project,
        branch,
        commit,
        text: before,
        element,
        target: from,
      } = state;
      requireLab(args.base === commit, stale);
      if (name === 'commit_reconnect') {
        requireLab(
          pending?.review === args.review && pending.base === commit,
          stale,
        );
        const { ticket } = pending;
        pending = undefined;
        const receipt = await session.confirm({ ticket });
        const saved = await read();
        assert.equal(receipt.commit, saved.commit);
        return { ...saved, parent: commit };
      }
      const revert = name === 'review_reconnect_revert';
      requireLab(
        element === args.element &&
          (revert
            ? args.commit === commit && from === pair.names.replacement
            : args.from === from),
        stale,
      );
      const to = revert ? 'original' : 'replacement';
      const after = pair[to].notation;
      const { ticket } = await session.review({
        project,
        branch,
        commit,
        text: after,
      });
      signal.throwIfAborted();
      const review = randomUUID();
      pending = { review, base: commit, ticket };
      return {
        project,
        branch,
        base: commit,
        review,
        element,
        owner: pair.names.owner,
        name: pair.names.name,
        source: pair.names.source,
        from,
        to: pair.names[to],
        before,
        after,
      };
    },
  };
}
