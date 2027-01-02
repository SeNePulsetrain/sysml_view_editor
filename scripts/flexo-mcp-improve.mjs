// Opt-in review only. Use measured SVG paths and the existing overview
// templates. Manual coordinates never become automatic by inference.
import { isDeepStrictEqual } from 'node:util';
import { requireLab } from './flexo-mcp-gateway.mjs';
import { intersects, nextTo } from './flexo-mcp-geometry.mjs';
import { alignPackage } from './flexo-mcp-package.mjs';
import { balanceTree } from './flexo-mcp-tree.mjs';

const incomplete =
  'Improve needs up to 64 symbols and 48 fully measured overview paths and labels.';
const manual =
  'No verified repair within the movable symbols. Inspect render_view and adjust manually.';

// The editor uses smooth steps. Coalesce straight runs so a crossing right
// on a sampling point still counts. Keep curved elbows as sampled chords.
function segments(points) {
  const result = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    requireLab(
      Number.isFinite(a.x) &&
        Number.isFinite(a.y) &&
        Number.isFinite(b.x) &&
        Number.isFinite(b.y),
      incomplete,
    );
    const previous = result.at(-1);
    if (previous && continues(previous.a, a, b)) previous.b = b;
    else result.push({ a, b });
  }
  requireLab(result.length <= 96, incomplete);
  return result;
}

function continues(start, a, b) {
  const x = a.x - start.x,
    y = a.y - start.y;
  const dx = b.x - a.x,
    dy = b.y - a.y;
  return x * dx + y * dy > 0 && Math.abs(x * dy - y * dx) < 1e-8;
}

function opposite({ a, b }, { a: p, b: q }) {
  const side = ({ x, y }) => (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
  return side(p) * side(q) < 0;
}

function crossingPairs(lines) {
  const pairs = [];
  for (const [i, line] of lines.entries()) {
    for (const other of lines.slice(0, i)) {
      if (line.ends.some((id) => other.ends.includes(id))) continue;
      if (
        line.segments.some((a) =>
          other.segments.some((b) => opposite(a, b) && opposite(b, a)),
        )
      )
        pairs.push({ type: 'lineCrossing', a: line.id, b: other.id });
    }
  }
  return pairs;
}

function corridor(points, label) {
  const xs = points.map((point) => point.x),
    ys = points.map((point) => point.y);
  if (label) {
    xs.push(label.x, label.x + label.width);
    ys.push(label.y, label.y + label.height);
  }
  const x = Math.floor(Math.min(...xs)),
    y = Math.floor(Math.min(...ys));
  return {
    x,
    y,
    width: Math.ceil(Math.max(...xs)) - x,
    height: Math.ceil(Math.max(...ys)) - y,
  };
}

function measure({ image, geometry }) {
  const { symbols, edges, quality } = image;
  const nodes = new Set(symbols.map((node) => node.symbol));
  requireLab(
    symbols.length <= 64 &&
      nodes.size === symbols.length &&
      !geometry?.nodeOverflow &&
      edges.length <= 48 &&
      geometry?.total === edges.length &&
      geometry.paths.length === edges.length,
    incomplete,
  );
  const paths = new Map(geometry.paths.map((path) => [path.id, path]));
  const lines = edges.map(({ id, from, to, label }) => {
    const path = paths.get(id);
    requireLab(
      paths.delete(id) &&
        nodes.has(from) &&
        nodes.has(to) &&
        path.points.length >= 2 &&
        path.points.length <= 1025 &&
        path.spacing > 0 &&
        path.spacing <= 8 &&
        (!label ||
          (path.label?.width > 0 &&
            path.label.height > 0 &&
            [
              path.label.x,
              path.label.y,
              path.label.width,
              path.label.height,
            ].every(Number.isFinite))),
      incomplete,
    );
    return {
      id,
      ends: [from, to],
      segments: segments(path.points),
      box: corridor(path.points, path.label),
    };
  });
  const crossings = crossingPairs(lines);
  const report = {
    ...quality,
    scope:
      'Symbol and SVG text boxes, sampled paths through symbols or over earlier labels, and crossing pairs of independent paths. Shared endpoints, coincident lines and glyphs are excluded.',
    crossingPairs: crossings.length,
    count: quality.count + crossings.length,
    issues: [...quality.issues, ...crossings].slice(0, 32),
  };
  return { image: { ...image, quality: report }, lines };
}

function localMoves({ image, lines }, movable) {
  const { symbols, quality } = image;
  const anchors = symbols.filter((node) => !movable.has(node.symbol));
  const blockers = new Set(
    quality.issues
      .filter(({ type }) => type === 'lineOnSymbol' || type === 'labelOnSymbol')
      .map(({ b }) => b),
  );
  const queue = [];
  for (const node of symbols) {
    if (!movable.has(node.symbol)) continue;
    if (
      blockers.has(node.symbol) ||
      anchors.some((other) => intersects(node, other))
    )
      queue.push(node);
    else anchors.push(node);
  }
  const moves = [];
  for (const node of queue) {
    // Stay outside the measured corridor of unrelated branches. Incident
    // paths will be recomputed by the editor and verified on a fresh render.
    const routes = lines
      .filter(({ ends }) => !ends.includes(node.symbol))
      .map(({ box }) => box);
    const point = nextTo(node, [...anchors, ...routes]);
    if (!point) return [];
    anchors.push(point);
    moves.push({ symbol: node.symbol, x: point.x, y: point.y });
  }
  return moves;
}

function* candidates(scene, geometry, kind, movable) {
  const local = localMoves(scene, movable);
  if (local.length) yield local;
  const { symbols, edges } = scene.image;
  const template = kind === 'package' ? alignPackage : balanceTree;
  let previous;
  for (const grouped of kind === 'package' ? [true, false] : [false]) {
    const moves = template(symbols, edges, geometry, grouped).filter((move) =>
      movable.has(move.symbol),
    );
    if (
      moves.length &&
      !isDeepStrictEqual(local, moves) &&
      !isDeepStrictEqual(previous, moves)
    )
      yield moves;
    previous = moves;
  }
}

export async function improveLayout(spec, allowed, draw) {
  requireLab(
    !spec.revision.version || allowed?.length,
    'Explicitly list movable symbols for a saved layout.',
  );
  const initial = await draw(spec.revision.presentation);
  const before = measure(initial);
  const { positions, quality, modelHash, symbols, edges } = before.image;
  const movable = new Set(allowed ?? symbols.map((node) => node.symbol));
  requireLab(
    movable.size &&
      (!allowed || movable.size === allowed.length) &&
      [...movable].every((id) => Object.hasOwn(positions, id)),
    'Supply each movable symbol from render_view at most once.',
  );
  requireLab(quality.count, 'No measured layout problems were found.');
  for (const moves of candidates(
    before,
    initial.geometry,
    spec.key.kind,
    movable,
  )) {
    const next = { ...positions };
    for (const { symbol, x, y } of moves) next[symbol] = { x, y };
    if (isDeepStrictEqual(positions, next)) continue;
    const presentation = {
      positions: next,
      modelHash,
      sourceHash: spec.sourceHash,
    };
    const { image } = measure(await draw(presentation));
    requireLab(
      image.modelHash === modelHash &&
        isDeepStrictEqual(image.edges, edges) &&
        isDeepStrictEqual(image.positions, next),
      incomplete,
    );
    if (!image.quality.count)
      return { presentation, image, moves, previousQuality: quality };
  }
  requireLab(false, manual);
}
