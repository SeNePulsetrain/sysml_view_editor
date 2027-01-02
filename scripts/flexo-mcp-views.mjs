import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import Type from 'typebox';
import { identifier } from '../src/lib/workbench/entry/drawing-source.ts';
import {
  checkedLayout,
  LayoutKindSchema,
  layoutDefinition,
  readLayoutKey,
} from '../src/lib/workbench/entry/shared-view.ts';
import {
  maxLayoutSteps,
  readLayoutSteps,
  transferLayout,
} from '../src/lib/workbench/entry/layout-transfer.ts';
import { PointSchema } from '../src/lib/workspace/views/presentation-schema.ts';
import {
  LabError,
  requireLab,
  stale,
  unknown,
  uuid,
} from './flexo-mcp-gateway.mjs';
import { inspectGeometry, separated } from './flexo-mcp-geometry.mjs';
import { improveLayout } from './flexo-mcp-improve.mjs';
import { balanceTree } from './flexo-mcp-tree.mjs';
import { layoutProposal, proposedMoves } from './flexo-mcp-layout-proposal.mjs';
import { alignPackage } from './flexo-mcp-package.mjs';
import { renderView } from './flexo-mcp-render.mjs';

const object = (fields) => Type.Object(fields, { additionalProperties: false });
const choice = {
  base: uuid,
  owner: Type.String({ pattern: identifier.source }),
  kind: LayoutKindSchema,
};
const version = Type.Integer({ minimum: 0, maximum: 999999999999999 });
const savedVersion = Type.Integer({ minimum: 1, maximum: 999999999999999 });
const selection = object({ ...choice, version: Type.Optional(savedVersion) });
const move = object({
  symbol: Type.String({ pattern: '^n[0-9]{1,6}$' }),
  ...PointSchema.properties,
});
const staleLayout =
  'The layout or model changed. Read the current view and request a new review.';
const missing =
  'That layout review is unavailable in this session. Request a new review.';

const historyChoice = {
  ...choice,
  kind: Type.Union([Type.Literal('overview'), Type.Literal('package')]),
  version: savedVersion,
};
const digest = Type.String({ pattern: '^[a-f0-9]{64}$' });
const sharedMoves = object({
  ...historyChoice,
  project: uuid,
  branch: uuid,
  sourceHash: digest,
  modelHash: digest,
  layoutHash: digest,
  moves: Type.Array(move, { minItems: 1, maxItems: 64 }),
});
export const readViews = [
  [
    'read_view',
    'Read a layout at base commit. Use a definition name as owner for structure or overview and the package name for package. Omit version for latest. Version 0 means automatic positions.',
    selection,
  ],
  [
    'render_view',
    'For kind package use the package name as owner. Open the named diagram in the local editor and return the PNG, verified subjects, sizes and absolute symbol coordinates. Omit version for latest.',
    selection,
  ],
  [
    'compare_layout',
    `Compare saved overview or package positions from an earlier version (from) to the current version (version) at base. Shows up to ${maxLayoutSteps} successive changes, including moves later undone. No author information is stored.`,
    object({ ...historyChoice, from: savedVersion }),
  ],
];

export const reviewViews = [
  [
    'review_layout',
    'Preview a layout at the exact base commit and current layout version. Use absolute x and y coordinates from render_view. Pass empty moves to propose the first automatic layout. For overviews with empty moves, arrange may be separate-overlaps to move colliding symbols or balance-tree to center one parent above its direct children in their current left-to-right order. For a package overview use align-package with empty moves to layer definitions, members and shared types. Use improve with empty moves to repair measured overview or package overlaps and routing issues. For saved versions explicitly supply movable symbol IDs from render_view. All others stay fixed. Inspect previousQuality, quality and the preview. Replaces only the prior layout review in this session. Pass only layoutProposal, when present, for independent review in another client.',
    object({
      ...choice,
      version,
      moves: Type.Array(move, { maxItems: 64 }),
      movable: Type.Optional(
        Type.Array(move.properties.symbol, {
          minItems: 1,
          maxItems: 64,
          uniqueItems: true,
        }),
      ),
      arrange: Type.Optional(
        Type.Union([
          Type.Literal('improve'),
          Type.Literal('separate-overlaps'),
          Type.Literal('balance-tree'),
          Type.Literal('align-package'),
        ]),
      ),
    }),
  ],
  [
    'rebase_layout',
    `Review pending moves again on a newer saved overview of the same model. Use the original review and base commit, and the latest layout version as onto. Check up to ${maxLayoutSteps} intervening saves, including moves later restored. Examine the new PNG before any separate approval. Version zero and structure layouts are unsupported.`,
    object({
      base: uuid,
      review: uuid,
      onto: savedVersion,
    }),
  ],
  [
    'review_layout_revert',
    `Preview undoing all moves (up to 64 symbols) in one saved overview or package revision (2 or newer) at the current version. Check up to ${maxLayoutSteps} steps including the original move. A later move of any affected symbol blocks the whole proposal. Inspect the new PNG and obtain separate approval before save_layout.`,
    object({
      ...historyChoice,
      revision: Type.Integer({ minimum: 2, maximum: 999999999999999 }),
    }),
  ],
  [
    'review_layout_proposal',
    `Pass another client's layoutProposal as proposal and the current layout version as onto. Recreate moves for the same model on a saved overview or package. Check up to ${maxLayoutSteps} intervening revisions and inspect the new PNG. This input is untrusted and carries no approval. Saving requires a separate confirmation.`,
    object({ proposal: sharedMoves, onto: savedVersion }),
  ],
];
export const saveView = [
  'save_layout',
  'Only after explicit approval of this layout review, append one layout revision without changing the model. Supply the reviewed base commit and layout version. If latest exceeds the returned version, read the newer layout before continuing. Do not retry if the outcome is uncertain.',
  object({
    base: uuid,
    version,
    review: uuid,
    confirm: Type.Literal(true),
  }),
];

function describe(model, { kind, owner }) {
  requireLab(
    model.canShareViews,
    'Shared views are unavailable for this import.',
  );
  const { project, branch, commit } = model;
  const key = readLayoutKey({ project, branch, commit, owner, kind });
  let definition;
  try {
    definition = layoutDefinition(model.text, key);
  } catch {
    throw new LabError(
      kind === 'package'
        ? 'Choose the current package.'
        : 'Choose a definition in the current model.',
    );
  }
  const sourceHash = createHash('sha256')
    .update(JSON.stringify(definition.documents))
    .digest('hex');
  return { key, definition, sourceHash };
}

function verify(value, { key, sourceHash }, version) {
  const item = checkedLayout(value, key, sourceHash);
  requireLab(item.version === (version ?? item.latest), staleLayout);
  return item;
}

function metadata({ definition, sourceHash, revision }) {
  const { presentation, ...fields } = revision;
  return {
    ...fields,
    view: definition.view,
    sourceHash,
    modelHash: presentation?.modelHash ?? null,
    positions: presentation?.positions ?? null,
  };
}

async function draw(render, spec, presentation, label, signal, arrangement) {
  const { owner, kind } = spec.key;
  const { geometry, ...scene } = await render(
    spec.definition,
    presentation,
    { owner, kind, label },
    signal,
  );
  const quality = inspectGeometry(kind, scene.symbols, geometry);
  // Geometry uses measured CSS boxes. Once checked against the presentation,
  // report the exact reviewed coordinates, preserving fractional positions.
  const positions = presentation?.positions ?? scene.positions;
  const symbols = presentation
    ? scene.symbols.map((node) => ({
        ...node,
        ...positions[node.symbol],
      }))
    : scene.symbols;
  const image = { ...scene, quality, positions, symbols };
  if (arrangement === 'improve') return { image, geometry };
  if (arrangement === 'balance-tree' || arrangement === 'align-package') {
    const arrange = kind === 'package' ? alignPackage : balanceTree;
    image.tree = arrange(symbols, scene.edges, geometry);
  }
  return image;
}

function applyMoves(initial, moves) {
  const seen = new Set(),
    positions = { ...initial };
  for (const { symbol, x, y } of moves) {
    requireLab(
      Object.hasOwn(positions, symbol) && !seen.has(symbol),
      'Supply each existing symbol at most once.',
    );
    seen.add(symbol);
    positions[symbol] = { x, y };
  }
  return positions;
}

function checkArrangement({ arrange, kind, moves, movable, version }) {
  requireLab(
    movable === undefined || arrange === 'improve',
    'Use movable only with improve.',
  );
  requireLab(
    arrange !== 'improve' || !version || movable?.length,
    'Explicitly list movable symbols for a saved layout.',
  );
  if (arrange === undefined) return;
  requireLab(
    ['separate-overlaps', 'balance-tree', 'align-package', 'improve'].includes(
      arrange,
    ),
    'Unknown layout arrangement.',
  );
  requireLab(
    ((kind === 'overview' && arrange !== 'align-package') ||
      (kind === 'package' && arrange !== 'balance-tree')) &&
      moves.length === 0,
    'Automatic arrangement needs an overview and empty moves.',
  );
}

async function preview(render, spec, args, signal) {
  const before = spec.revision.presentation;
  const balance =
    args.arrange === 'balance-tree' || args.arrange === 'align-package';
  const label = 'Preview v' + (spec.revision.version + 1);
  if (args.arrange === 'improve')
    return improveLayout(spec, args.movable, (presentation) =>
      draw(render, spec, presentation, label, signal, 'improve'),
    );
  const initial =
    before && !args.arrange
      ? before
      : await draw(render, spec, before, label, signal, args.arrange);
  const requested = balance
    ? initial.tree
    : args.arrange
      ? separated(initial.symbols)
      : args.moves;
  // JSON encodes negative zero as zero in the gateway request and receipt.
  const moves = requested.map(({ symbol, x, y }) => ({
    symbol,
    x: x === 0 ? 0 : x,
    y: y === 0 ? 0 : y,
  }));
  const positions = applyMoves(initial.positions, moves);
  requireLab(
    !before || !isDeepStrictEqual(positions, before.positions),
    'The saved layout already matches this proposal.',
  );
  const presentation = {
    positions,
    modelHash: initial.modelHash,
    sourceHash: spec.sourceHash,
  };
  const { tree, ...image } = moves.length
    ? await draw(render, spec, presentation, label, signal, args.arrange)
    : initial;
  if (balance)
    requireLab(
      tree.length === 0 &&
        image.quality.count === 0 &&
        isDeepStrictEqual(image.edges, initial.edges),
      'The overview preview still has geometry or label problems. Inspect render_view and adjust manually.',
    );
  requireLab(
    !image.quality.issues.some((item) => item.type === 'overlap'),
    'The proposed layout overlaps other symbols. Check their dimensions in render_view.',
  );
  return {
    presentation,
    image,
    moves,
    ...(args.arrange ? { previousQuality: initial.quality } : {}),
  };
}

async function transferredMoves(client, item, latest, signal) {
  const original = item.spec.revision;
  const steps = await readLayoutSteps(
    original,
    latest.revision,
    (version) => client.layout(latest.key, signal, version),
    signal,
  );
  const transfer = transferLayout(
    original,
    item.presentation,
    latest.revision,
    steps,
  );
  requireLab(
    transfer.kind !== 'same',
    'Those layout changes are already present.',
  );
  if (transfer.kind === 'conflict')
    throw new LabError(
      'Conflicting moves for ' +
        transfer.symbols.join(', ') +
        '. Review these symbols manually.',
    );
  requireLab(
    transfer.kind === 'independent',
    'The saved layout and reviewed symbols no longer match.',
  );
  return Object.entries(transfer.presentation.positions)
    .filter(
      ([symbol, position]) =>
        !isDeepStrictEqual(
          position,
          latest.revision.presentation.positions[symbol],
        ),
    )
    .map(([symbol, position]) => ({ symbol, ...position }));
}

function layoutMoves(before, after) {
  const ids = Object.keys(after.positions).sort();
  requireLab(
    before.modelHash === after.modelHash &&
      ids.length === Object.keys(before.positions).length &&
      ids.every((id) => Object.hasOwn(before.positions, id)),
    staleLayout,
  );
  return ids
    .filter(
      (id) => !isDeepStrictEqual(before.positions[id], after.positions[id]),
    )
    .map((symbol) => ({
      symbol,
      before: before.positions[symbol],
      after: after.positions[symbol],
    }));
}

// Use consecutive immutable revisions. Comparing just the two endpoints
// would hide a competing edit to a symbol that later returned to its origin.
async function layoutChanges(client, spec, from, signal) {
  const current = spec.revision;
  requireLab(
    current.kind !== 'structure' &&
      from >= 1 &&
      from <= current.version &&
      current.version - from <= maxLayoutSteps,
    'Choose a saved overview within the supported history range.',
  );
  const changes = [];
  let previous;
  for (let version = from; version <= current.version; version++) {
    signal.throwIfAborted();
    const item =
      version === current.version
        ? current
        : verify(await client.layout(spec.key, signal, version), spec, version);
    requireLab(item.latest === current.version, staleLayout);
    if (previous)
      changes.push({
        version,
        moves: layoutMoves(previous, item.presentation),
      });
    previous = item.presentation;
  }
  return changes;
}

function inverseMoves([original, ...later]) {
  requireLab(
    original?.moves.length && original.moves.length <= 64,
    'Choose a saved revision with between 1 and 64 moves.',
  );
  const touched = new Set(
    later.flatMap((change) => change.moves.map((move) => move.symbol)),
  );
  requireLab(
    !original.moves.some((move) => touched.has(move.symbol)),
    'A later revision moved an affected symbol. Review these changes manually.',
  );
  return original.moves.map(({ symbol, before }) => ({ symbol, ...before }));
}

async function receivedDraft(client, render, latest, proposal, signal) {
  const current = latest.revision;
  requireLab(
    proposal.version <= current.version &&
      current.version - proposal.version <= maxLayoutSteps,
    'Choose a saved overview within the supported history range.',
  );
  const saved =
    proposal.version === current.version
      ? current
      : verify(
          await client.layout(latest.key, signal, proposal.version),
          latest,
          proposal.version,
        );
  requireLab(saved.latest === current.version, staleLayout);
  const moves = proposedMoves(saved, proposal);
  // Reconstruct the original review at its own revision. Only the latest
  // pointer changes between an immutable save and its historical readback.
  const spec = { ...latest, revision: { ...saved, latest: saved.version } };
  const draft = await preview(render, spec, { moves }, signal);
  if (saved.version === current.version) return draft;
  const combined = await transferredMoves(
    client,
    { spec, presentation: draft.presentation },
    latest,
    signal,
  );
  return {
    ...(await preview(render, latest, { moves: combined }, signal)),
    transferredFrom: saved.version,
  };
}

function layoutReader(client, current, render) {
  async function load(args, signal, version) {
    const model = await current(args.base, signal);
    const spec = describe(model, args);
    const revision = verify(
      await client.layout(spec.key, signal, version),
      spec,
      version,
    );
    return { ...spec, revision };
  }
  async function history(args, from, signal) {
    const spec = await load(args, signal);
    requireLab(spec.revision.version === args.version, staleLayout);
    const changes = await layoutChanges(client, spec, from, signal);
    return { spec, changes };
  }
  async function unchanged(spec, signal) {
    const latest = await load({ ...spec.key, base: spec.key.commit }, signal);
    requireLab(
      isDeepStrictEqual(spec.revision, latest.revision) &&
        latest.sourceHash === spec.sourceHash,
      staleLayout,
    );
  }
  async function read(tool, args, signal) {
    if (tool === 'compare_layout') {
      const { spec, changes } = await history(args, args.from, signal);
      await unchanged(spec, signal);
      return { ...spec.key, from: args.from, version: args.version, changes };
    }
    const spec = await load(args, signal, args.version);
    if (tool === 'read_view') return metadata(spec);
    const { version, presentation } = spec.revision;
    const label = version ? 'Layout v' + version : 'Automatic layout';
    return {
      ...metadata(spec),
      ...(await draw(render, spec, presentation, label, signal)),
    };
  }
  return { load, history, unchanged, read };
}

export function viewSession(client, current, block, render = renderView) {
  const { load, history, unchanged, read } = layoutReader(
    client,
    current,
    render,
  );
  let pending;
  async function revert(args, signal) {
    const { spec, changes } = await history(args, args.revision - 1, signal);
    const draft = await preview(
      render,
      spec,
      { moves: inverseMoves(changes) },
      signal,
    );
    await unchanged(spec, signal);
    return stage(spec, { ...draft, revertedRevision: args.revision }, signal);
  }
  async function receive({ proposal, onto }, signal) {
    const latest = await load(proposal, signal);
    requireLab(latest.revision.version === onto, staleLayout);
    const draft = await receivedDraft(client, render, latest, proposal, signal);
    await unchanged(latest, signal);
    return stage(latest, draft, signal);
  }
  function requireReview({ review, base }) {
    requireLab(
      pending &&
        pending.review === review &&
        pending.expires > Date.now() &&
        pending.spec.key.commit === base,
      missing,
    );
    return pending;
  }
  function stage(spec, { presentation, image, ...proposal }, signal) {
    signal.throwIfAborted();
    const review = randomUUID();
    pending = {
      review,
      spec,
      presentation,
      expires: Date.now() + 300000,
      consumed: false,
      revertedRevision: proposal.revertedRevision,
    };
    return {
      ...metadata(spec),
      ...image,
      ...proposal,
      ...layoutProposal(spec.revision, proposal),
      review,
      base: spec.key.commit,
      next: spec.revision.version + 1,
      before: spec.revision.presentation?.positions ?? null,
    };
  }
  async function review(args, signal) {
    checkArrangement(args);
    const spec = await load(args, signal);
    requireLab(args.version === spec.revision.version, staleLayout);
    const candidate = await preview(render, spec, args, signal);
    if (
      args.arrange === 'balance-tree' ||
      args.arrange === 'align-package' ||
      args.arrange === 'improve'
    )
      await unchanged(spec, signal);
    return stage(spec, candidate, signal);
  }

  async function rebase(args, signal) {
    const item = requireReview(args);
    requireLab(
      !item.revertedRevision,
      'Review the layout reversal again at the current version.',
    );
    const original = item.spec.revision;
    requireLab(
      original.version > 0 && original.kind !== 'structure',
      'Only saved overview layouts support transfer.',
    );
    requireLab(args.onto > original.version, staleLayout);
    requireLab(
      args.onto - original.version <= maxLayoutSteps,
      'Too many layout versions. Review a new proposal at the latest layout.',
    );
    const latest = await load({ ...item.spec.key, base: args.base }, signal);
    requireLab(latest.revision.version === args.onto, staleLayout);
    const moves = await transferredMoves(client, item, latest, signal);
    const draft = await preview(render, latest, { moves }, signal);
    await unchanged(latest, signal);
    requireReview(args);
    return stage(
      latest,
      { ...draft, transferredFrom: original.version },
      signal,
    );
  }
  async function confirm({ review, base, version }, signal) {
    const item = requireReview({ review, base });
    requireLab(
      !item.consumed && item.spec.revision.version === version,
      missing,
    );
    const { spec, presentation } = item;
    // A stale approval may describe a later rebase, never another POST.
    item.consumed = true;
    await unchanged(spec, signal);
    let response;
    try {
      response = await client.layout(spec.key, signal, undefined, {
        base: version,
        presentation,
      });
      const saved = verify(response, spec);
      if (
        saved.version !== version + 1 ||
        !isDeepStrictEqual(saved.presentation, presentation)
      )
        throw new Error();
      // A peer may have appended another layout after our receipt.
      // Only the latest pointer can change on an immutable revision.
      const result = await load({ ...spec.key, base }, signal, saved.version);
      if (
        !isDeepStrictEqual(result.revision, {
          ...saved,
          latest: result.revision.latest,
        })
      )
        throw new Error();
      pending = undefined;
      return metadata(result);
    } catch (error) {
      if (!response && error instanceof LabError && error.message === stale)
        throw new LabError(staleLayout);
      pending = undefined;
      block();
      throw new LabError(unknown);
    }
  }
  return { read, review, revert, receive, rebase, confirm };
}
