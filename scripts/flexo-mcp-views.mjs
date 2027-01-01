import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import Type from 'typebox';
import {
  identifier,
  parseStructure,
} from '../src/lib/workbench/entry/drawing-source.ts';
import {
  checkedLayout,
  layoutDefinition,
  readLayoutKey,
} from '../src/lib/workbench/entry/shared-view.ts';
import { PointSchema } from '../src/lib/workspace/views/presentation-schema.ts';
import {
  LabError,
  requireLab,
  stale,
  unknown,
  uuid,
} from './flexo-mcp-gateway.mjs';
import { inspectGeometry, separated } from './flexo-mcp-geometry.mjs';
import { renderView } from './flexo-mcp-render.mjs';

const object = (fields) => Type.Object(fields, { additionalProperties: false });
const choice = {
  base: uuid,
  owner: Type.String({ pattern: identifier.source }),
  kind: Type.Union([Type.Literal('structure'), Type.Literal('overview')]),
};
const version = Type.Integer({ minimum: 0, maximum: 999999999999999 });
const selection = object({
  ...choice,
  version: Type.Optional(
    Type.Integer({ minimum: 1, maximum: 999999999999999 }),
  ),
});
const move = object({
  symbol: Type.String({ pattern: '^n[0-9]{1,6}$' }),
  ...PointSchema.properties,
});
const staleLayout =
  'The layout or model changed. Read the current view and request a new review.';

export const readViews = [
  [
    'read_view',
    'Read one shared layout for a definition at base commit. Omit version for latest. Version 0 means automatic positions.',
    selection,
  ],
  [
    'render_view',
    'Open the named diagram in the local editor and return the PNG, verified subjects, sizes and absolute symbol coordinates. Omit version for latest.',
    selection,
  ],
];

export const writeViews = [
  [
    'review_layout',
    'Preview a layout at the exact base commit and current layout version. Use absolute x and y coordinates from render_view. Pass empty moves to propose saving the first automatic layout, or empty moves with arrange set to separate-overlaps to separate overlapping overview symbols. Inspect the preview and remaining line or label warnings. Replaces only the prior layout review in this session.',
    object({
      ...choice,
      version,
      moves: Type.Array(move, { maxItems: 64 }),
      arrange: Type.Optional(Type.Literal('separate-overlaps')),
    }),
  ],
  [
    'save_layout',
    'Only after explicit approval of this layout review, append one layout revision without changing the model. Supply the reviewed base commit and layout version. Do not retry if the outcome is uncertain.',
    object({
      base: uuid,
      version,
      review: uuid,
      confirm: Type.Literal(true),
    }),
  ],
];

function describe(model, { kind, owner }) {
  requireLab(
    model.canShareViews,
    'Shared views are unavailable for this import.',
  );
  requireLab(
    parseStructure(model.text)?.owners.includes(owner),
    'Choose a definition in the current model.',
  );
  const { project, branch, commit } = model;
  const key = readLayoutKey({ project, branch, commit, owner, kind });
  const definition = layoutDefinition(model.text, key);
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

async function draw(render, spec, presentation, label, signal) {
  const { owner, kind } = spec.key;
  const { geometry, ...scene } = await render(
    spec.definition,
    presentation,
    { owner, kind, label },
    signal,
  );
  const quality = inspectGeometry(kind, scene.symbols, geometry);
  if (!presentation) return { ...scene, quality };
  // Geometry uses measured CSS boxes. Once checked against the presentation,
  // report the exact reviewed coordinates, preserving fractional positions.
  const positions = presentation.positions;
  const symbols = scene.symbols.map((node) => ({
    ...node,
    ...positions[node.symbol],
  }));
  return { ...scene, quality, positions, symbols };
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

async function preview(render, spec, args, signal) {
  const before = spec.revision.presentation;
  const label = 'Preview v' + (spec.revision.version + 1);
  const initial =
    before && !args.arrange
      ? before
      : await draw(render, spec, before, label, signal);
  const requested = args.arrange ? separated(initial.symbols) : args.moves;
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
  const image = moves.length
    ? await draw(render, spec, presentation, label, signal)
    : initial;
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

export function viewSession(client, current, block, render = renderView) {
  let pending;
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
  async function read(tool, args, signal) {
    const spec = await load(args, signal, args.version);
    if (tool === 'read_view') return metadata(spec);
    const { version, presentation } = spec.revision;
    const label = version ? 'Layout v' + version : 'Automatic layout';
    return {
      ...metadata(spec),
      ...(await draw(render, spec, presentation, label, signal)),
    };
  }
  async function review(args, signal) {
    requireLab(
      !args.arrange || (args.kind === 'overview' && args.moves.length === 0),
      'Automatic separation needs an overview and empty moves.',
    );
    const spec = await load(args, signal);
    requireLab(args.version === spec.revision.version, staleLayout);
    const { presentation, image, ...proposal } = await preview(
      render,
      spec,
      args,
      signal,
    );
    signal.throwIfAborted();
    const review = randomUUID();
    pending = { review, spec, presentation, expires: Date.now() + 300000 };
    return {
      ...metadata(spec),
      ...image,
      ...proposal,
      review,
      base: args.base,
      next: args.version + 1,
      before: spec.revision.presentation?.positions ?? null,
    };
  }
  async function confirm({ review, base, version }, signal) {
    requireLab(
      pending &&
        pending.review === review &&
        pending.expires > Date.now() &&
        pending.spec.key.commit === base &&
        pending.spec.revision.version === version,
      'That layout review is unavailable in this session. Request a new review.',
    );
    const { spec, presentation } = pending;
    pending = undefined;
    const latest = await load({ ...spec.key, base }, signal);
    requireLab(
      isDeepStrictEqual(spec.revision, latest.revision) &&
        latest.sourceHash === spec.sourceHash,
      staleLayout,
    );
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
      const result = await load({ ...spec.key, base }, signal);
      if (!isDeepStrictEqual(result.revision, saved)) throw new Error();
      return metadata(result);
    } catch (error) {
      if (!response && error instanceof LabError && error.message === stale)
        throw new LabError(staleLayout);
      block();
      throw new LabError(unknown);
    }
  }
  return { read, review, confirm };
}
