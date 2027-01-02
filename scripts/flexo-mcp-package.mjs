import { requireLab } from './flexo-mcp-gateway.mjs';

const invalid =
  'Choose a package overview with complete measured labels, unambiguous ownership and acyclic local types.';

function measuredSpacing(edges, geometry) {
  requireLab(
    !geometry?.nodeOverflow &&
      edges.length <= 48 &&
      geometry?.total === edges.length &&
      geometry.paths?.length === edges.length,
    invalid,
  );
  const labels = new Map(geometry.paths.map(({ id, label }) => [id, label]));
  let width = 0,
    height = 0;
  for (const edge of edges) {
    const label = labels.get(edge.id);
    requireLab(
      label?.width > 0 &&
        label.height > 0 &&
        Number.isFinite(label.width) &&
        Number.isFinite(label.height),
      invalid,
    );
    labels.delete(edge.id);
    width = Math.max(width, label.width);
    height = Math.max(height, label.height);
  }
  // Neighboring labels can be halfway between the targets and a shared endpoint.
  return {
    horizontal: 2 * (Math.round(width) + 24),
    vertical: Math.max(80, 2 * Math.round(height) + 32),
  };
}

function links(symbols, edges, pkg) {
  const nodes = new Map(symbols.map((node) => [node.symbol, node]));
  const parents = new Map(symbols.map((node) => [node.symbol, []]));
  const typed = new Set();
  requireLab(nodes.size === symbols.length, invalid);
  for (const edge of edges) {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    requireLab(from && to, invalid);
    if (edge.kind === 'typing') {
      requireLab(
        from.kind === 'part' && to.kind === 'part def' && !typed.has(edge.from),
        invalid,
      );
      typed.add(edge.from);
    } else {
      requireLab(
        from.kind === 'part def' &&
          to.parent === edge.from &&
          ((edge.kind === 'composition' && to.kind === 'part') ||
            (edge.kind === 'reference' && to.kind === 'attribute')),
        invalid,
      );
    }
    parents.get(to.symbol).push(from.symbol);
  }
  for (const node of symbols) {
    if (node === pkg) continue;
    if (node.kind === 'part def')
      requireLab(node.parent === pkg.symbol, invalid);
    else requireLab(parents.get(node.symbol).length === 1, invalid);
  }
  return parents;
}

const mean = (numbers) =>
  numbers.reduce((sum, value) => sum + value, 0) / numbers.length;

// Pool neighboring centers that are too close. Subtracting the minimum
// stride makes each run of colliding targets share one offset.
function pack(row, stride) {
  const runs = [];
  for (const [index, entry] of row.entries()) {
    let sum = entry.center - index * stride;
    let count = 1;
    while (runs.length && runs.at(-1).offset > sum / count) {
      const previous = runs.pop();
      sum += previous.sum;
      count += previous.count;
    }
    runs.push({ sum, count, offset: sum / count });
  }
  return runs
    .flatMap(({ count, offset }) => Array(count).fill(offset))
    .map((offset, i) => offset + i * stride);
}

function arrangeRows(nodes, parents, spacing, offsets = new Map()) {
  const centers = new Map(),
    points = [];
  let y = 12;
  let pending = nodes;
  while (pending.length) {
    const ready = pending.filter((node) =>
      parents.get(node.symbol).every((id) => centers.has(id)),
    );
    requireLab(ready.length > 0, invalid);
    const row = ready
      .map((node) => {
        const targets = parents.get(node.symbol).map((id) => centers.get(id));
        return { node, center: targets.length ? mean(targets) : 0 };
      })
      .sort((a, b) => a.center - b.center);
    const step = Math.max(
      spacing.horizontal,
      ...ready.map((node) => Math.round(node.width) + 48),
    );
    const xs = pack(row, step);
    // Smooth-step elbows lie halfway between rows. Leave the last inbound
    // elbow above this row and the first outbound one below its deepest box.
    const depth = Math.max(
      ...ready.map((node) => offsets.get(node.symbol) ?? 0),
    );
    y += depth;
    for (const [i, { node }] of row.entries()) {
      centers.set(node.symbol, xs[i]);
      points.push({
        node,
        x: xs[i] - Math.round(node.width) / 2,
        y: y + (offsets.get(node.symbol) ?? 0),
      });
    }
    y +=
      Math.max(...ready.map((node) => Math.round(node.height))) +
      spacing.vertical +
      2 * depth;
    pending = pending.filter((node) => !centers.has(node.symbol));
  }
  return points;
}

// Place siblings that use the same local definition together. The SVG paints
// edges in evaluator order. Fan in from the outside so later, shorter paths
// leave earlier labels visible. Larger groups also need separate bend heights.
function groupUsages(symbols, edges, spacing) {
  const members = new Map(symbols.map((node) => [node.symbol, node]));
  const groups = new Map(),
    membership = new Map();
  for (const edge of edges) {
    if (edge.kind !== 'typing') continue;
    const node = members.get(edge.from);
    const key = node.parent + ':' + edge.to;
    if (!groups.has(key)) groups.set(key, []);
    const group = groups.get(key);
    group.push(node);
    membership.set(node, group);
  }
  const offsets = new Map();
  const order = [];
  for (const node of symbols) {
    const group = membership.get(node);
    if (!group) order.push(node);
    else if (!offsets.has(node.symbol)) {
      const arranged = Array(group.length);
      for (const [i, child] of group.entries()) {
        const tier = Math.floor(i / 2);
        arranged[i % 2 ? group.length - 1 - tier : tier] = child;
        const offset =
          group.length > 4 ? tier * Math.ceil(spacing.vertical / 2) : 0;
        offsets.set(child.symbol, offset);
      }
      order.push(...arranged);
    }
  }
  return { order, offsets };
}

export function alignPackage(symbols, edges, geometry, grouped = false) {
  const roots = symbols.filter((node) => !node.parent);
  const pkg = roots[0];
  requireLab(
    roots.length === 1 &&
      pkg.kind === 'package' &&
      symbols.length > 1 &&
      symbols.length <= 64,
    invalid,
  );
  const spacing = measuredSpacing(edges, geometry);
  const parents = links(symbols, edges, pkg);
  const groups = grouped ? groupUsages(symbols, edges, spacing) : null;
  const points = arrangeRows(
    (groups?.order ?? symbols).filter((node) => node !== pkg),
    parents,
    spacing,
    groups?.offsets,
  );
  // The package symbol has no incident edges. Keep it left of the first row.
  points.push({
    node: pkg,
    x: points[0].x - Math.round(pkg.width) - 48,
    y: 12,
  });
  const left = Math.min(...points.map((point) => point.x));
  const moves = [];
  for (const { node, x, y } of points) {
    const next = Math.round((x - left + 12) * 1000) / 1000;
    requireLab(Math.abs(next) <= 1e7 && Math.abs(y) <= 1e7, invalid);
    if (Math.abs(node.x - next) > 0.0001 || Math.abs(node.y - y) > 0.0001)
      moves.push({ symbol: node.symbol, x: next, y });
  }
  return moves;
}
