import { requireLab } from './flexo-mcp-gateway.mjs';

// Runs in the built editor. Measure the painted SVG edges, including curves
// and actual label bounds. Keep samples internal and cap the amount of work.
export function measureEdges(pane) {
  const layer = pane.querySelector('.react-flow__viewport');
  const scale = new DOMMatrix(getComputedStyle(layer).transform).a;
  const origin = layer.getBoundingClientRect();
  const project = (point) => ({
    x: (point.x - origin.left) / scale,
    y: (point.y - origin.top) / scale,
  });
  const groups = Array.from(layer.querySelectorAll('.react-flow__edge'));
  const paths = [];
  for (const [index, group] of groups.slice(0, 48).entries()) {
    const path = group.querySelector('.react-flow__edge-path');
    const text = group.querySelector('.react-flow__edge-text');
    const matrix = path?.getScreenCTM();
    if (!matrix) continue;
    const length = path.getTotalLength();
    const intervals = Math.min(512, Math.max(1, Math.ceil(length / 4)));
    const points = [];
    for (let i = 0; i <= intervals; i++) {
      const point = path.getPointAtLength((length * i) / intervals);
      points.push(project(point.matrixTransform(matrix)));
    }
    const rect = text?.getBoundingClientRect();
    const label =
      rect?.width && rect?.height
        ? {
            ...project(rect),
            width: rect.width / scale,
            height: rect.height / scale,
          }
        : null;
    paths.push({
      id: group.dataset.id ?? 'path-' + index,
      points,
      label,
      spacing: length / intervals,
    });
  }
  // Node text is HTML rather than part of the SVG edges. Moving symbols
  // cannot contain an unwrapped name that already spills outside its box.
  const nodeOverflow = Array.from(
    layer.querySelectorAll('.react-flow__node'),
  ).some((node) => node.scrollWidth > node.clientWidth);
  return { paths, total: groups.length, nodeOverflow };
}

function intersects(a, b, margin = 0) {
  return (
    a.x < b.x + b.width + margin &&
    b.x < a.x + a.width + margin &&
    a.y < b.y + b.height + margin &&
    b.y < a.y + a.height + margin
  );
}

function crosses(path, box) {
  return path.points.some(
    ({ x, y }) =>
      x > box.x + 0.5 &&
      y > box.y + 0.5 &&
      x < box.x + box.width - 0.5 &&
      y < box.y + box.height - 0.5,
  );
}

function checkLines(paths, symbols, report) {
  for (const [index, line] of paths.entries()) {
    for (const shape of symbols) {
      if (line.label && intersects(line.label, shape))
        report('labelOnSymbol', line.id, shape.symbol);
      if (crosses(line, shape)) report('lineOnSymbol', line.id, shape.symbol);
    }
    for (const previous of paths.slice(0, index)) {
      if (!previous.label) continue;
      if (line.label && intersects(previous.label, line.label))
        report('labelOnLabel', line.id, previous.id);
      // A later SVG group paints over the previous label. Earlier paths
      // behind opaque label backgrounds are deliberately excluded.
      if (crosses(line, previous.label))
        report('lineOnLabel', line.id, previous.id);
    }
  }
}

export function inspectGeometry(
  kind,
  symbols,
  geometry = { paths: [], total: 0 },
) {
  const { paths, total } = geometry;
  const overview = kind === 'overview' || kind === 'package';
  const issues = [];
  let count = 0;
  function report(type, a, b) {
    if (++count <= 32) issues.push({ type, a, b });
  }
  for (const [index, a] of symbols.entries()) {
    for (const b of symbols.slice(index + 1)) {
      if (!overview && a.parent !== b.parent) continue;
      if (intersects(a, b)) report('overlap', a.symbol, b.symbol);
    }
  }
  if (overview) checkLines(paths, symbols, report);
  const scope = overview
    ? 'Symbol and SVG text boxes, sampled paths through symbols and later SVG paths over earlier labels. No line-line or glyph checks.'
    : 'Sibling symbol boxes only. Nested containment, paths and text are not checked.';
  const coverage = overview
    ? {
        totalPaths: total,
        measuredPaths: paths.length,
        measuredLabels: paths.filter((path) => path.label).length,
        longestSampleGap: Math.ceil(
          Math.max(0, ...paths.map((path) => path.spacing)),
        ),
        pathLimit: 48,
      }
    : {};
  return { scope, ...coverage, count, issues };
}

// Keep earlier symbols as anchors. For each collision try the nearest
// horizontal and vertical neighbors of the anchors before dropping lower.
function available(box, anchors) {
  const candidates = [];
  for (const target of anchors) {
    candidates.push(
      { ...box, x: target.x + target.width + 36 },
      { ...box, x: target.x - box.width - 36 },
      { ...box, y: target.y + target.height + 50 },
      { ...box, y: target.y - box.height - 50 },
    );
  }
  const cost = (point) =>
    Math.abs(point.x - box.x) + 2 * Math.abs(point.y - box.y);
  return candidates
    .filter(
      (candidate) =>
        Math.abs(candidate.x) <= 1e7 && Math.abs(candidate.y) <= 1e7,
    )
    .sort((a, b) => cost(a) - cost(b))
    .find((candidate) =>
      anchors.every((anchor) => !intersects(candidate, anchor, 16)),
    );
}

export function separated(symbols) {
  requireLab(
    symbols.length <= 64,
    'Automatic separation is limited to 64 symbols.',
  );
  const anchors = [],
    queue = [],
    moves = [];
  for (const original of symbols) {
    if (anchors.some((anchor) => intersects(original, anchor)))
      queue.push(original);
    else anchors.push(original);
  }
  for (const original of queue) {
    const location = available(original, anchors);
    requireLab(
      location,
      'Move these symbols manually within the layout bounds.',
    );
    const { symbol, x, y } = location;
    moves.push({ symbol, x, y });
    anchors.push(location);
  }
  requireLab(
    moves.length,
    'No overlapping overview symbols were found. Review any line or label warnings separately.',
  );
  return moves;
}
