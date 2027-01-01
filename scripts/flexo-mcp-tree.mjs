import { requireLab } from './flexo-mcp-gateway.mjs';

const invalid =
  'Balancing requires one overview tree with a single parent, direct children and all branch labels measured.';
const center = (node) => node.x + node.width / 2;

function measuredBranches(root, children, edges, geometry) {
  requireLab(
    children.length > 0 &&
      children.length === edges.length &&
      geometry?.total === edges.length &&
      geometry.paths?.length === edges.length,
    invalid,
  );
  const missing = new Set(children.map((node) => node.symbol));
  const labels = new Map(geometry.paths.map((path) => [path.id, path.label]));
  const sizes = [];
  for (const edge of edges) {
    const label = labels.get(edge.id);
    requireLab(
      edge.from === root.symbol &&
        missing.delete(edge.to) &&
        edge.label &&
        label?.width > 0 &&
        label.height > 0 &&
        Number.isFinite(label.width) &&
        Number.isFinite(label.height),
      invalid,
    );
    labels.delete(edge.id);
    sizes.push(label);
  }
  return sizes;
}

function tree(symbols, edges, geometry) {
  requireLab(
    !geometry?.nodeOverflow,
    'A tree name overflows its symbol. Inspect the diagram manually.',
  );
  const root = symbols.find((node) => !node.parent);
  requireLab(root && symbols.length <= 49, invalid);
  const children = symbols.filter((node) => node !== root);
  requireLab(
    children.every(
      (node) => node.parent === root.symbol && node.symbol !== root.symbol,
    ),
    invalid,
  );
  const labels = measuredBranches(root, children, edges, geometry);
  // Stable sorting leaves coincident children in the evaluator's order.
  children.sort((a, b) => center(a) - center(b));
  return { root, children, labels };
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

// For fixed offsets, the median shift minimizes total absolute movement.
// Respect the existing top/left margin up to the editor's usual 12 pixels.
function align(nodes, axis, offsets) {
  const values = nodes.map((node) => node[axis]);
  const margin = Math.min(12, ...values);
  const shift = Math.max(
    margin - Math.min(...offsets),
    median(values.map((value, i) => value - offsets[i])),
  );
  return offsets.map((offset) => offset + shift);
}

function stride(children, labels) {
  // For a pair of branches the labels sit halfway to the targets. In
  // larger fans the outer labels can sit directly above their targets.
  const labelWidth = Math.round(
    Math.max(...labels.map((label) => label.width)),
  );
  const gaps = children
    .slice(1)
    .map((child, i) => center(child) - center(children[i]));
  return Math.max(
    Math.max(...children.map((node) => node.width)) + 48,
    (labelWidth + 24) * (children.length === 2 ? 2 : 1),
    gaps.length ? Math.min(...gaps) : 0,
  );
}

export function balanceTree(symbols, edges, geometry) {
  const { root, children, labels } = tree(symbols, edges, geometry);
  const nodes = [root, ...children];
  const step = stride(children, labels);
  const column = [(children.length - 1) / 2, ...children.map((_, i) => i)];
  const xs = align(
    nodes,
    'x',
    nodes.map((node, i) => column[i] * step - node.width / 2),
  );
  const row = Math.max(
    root.height + 80,
    root.height +
      2 * Math.round(Math.max(...labels.map((label) => label.height))) +
      32,
    median(children.map((node) => node.y)) - root.y,
  );
  const ys = align(nodes, 'y', [0, ...children.map(() => row)]);
  const moves = [];
  for (const [i, node] of nodes.entries()) {
    const x = xs[i],
      y = ys[i];
    requireLab(
      Math.abs(x) <= 1e7 && Math.abs(y) <= 1e7,
      'The tree cannot be balanced within the layout bounds.',
    );
    if (Math.abs(x - node.x) > 0.0001 || Math.abs(y - node.y) > 0.0001)
      moves.push({ symbol: node.symbol, x, y });
  }
  return moves;
}
