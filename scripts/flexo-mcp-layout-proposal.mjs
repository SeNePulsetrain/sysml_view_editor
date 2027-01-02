import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { requireLab } from './flexo-mcp-gateway.mjs';

// Bind coordinates to their stored origin, independent of JSON key order.
// This is a consistency check, not an author signature or an approval.
function origin({
  project,
  branch,
  commit: base,
  owner,
  kind,
  version,
  presentation,
}) {
  const { sourceHash, modelHash, positions } = presentation;
  const fields = {
    project,
    branch,
    base,
    owner,
    kind,
    version,
    sourceHash,
    modelHash,
  };
  const points = Object.keys(positions)
    .sort()
    .map((symbol) => [symbol, positions[symbol].x, positions[symbol].y]);
  const layoutHash = createHash('sha256')
    .update(JSON.stringify([fields, points]))
    .digest('hex');
  return { ...fields, layoutHash };
}

function effective({ positions }, moves) {
  return moves.filter(
    ({ symbol, x, y }) =>
      positions[symbol]?.x !== x || positions[symbol]?.y !== y,
  );
}

export function layoutProposal(revision, { moves, revertedRevision }) {
  if (!revision.version || revision.kind === 'structure' || revertedRevision)
    return {};
  const changed = effective(revision.presentation, moves);
  if (!changed.length || changed.length > 64) return {};
  return { layoutProposal: { ...origin(revision), moves: changed } };
}

export function proposedMoves(revision, { moves, ...reference }) {
  requireLab(
    revision.version > 0 &&
      revision.kind !== 'structure' &&
      isDeepStrictEqual(origin(revision), reference),
    'The proposed layout does not match the saved version of this view.',
  );
  requireLab(
    moves.length > 0 &&
      moves.length <= 64 &&
      effective(revision.presentation, moves).length === moves.length,
    'Include only symbols that change position.',
  );
  return moves;
}
