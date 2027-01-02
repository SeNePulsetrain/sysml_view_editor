import Type from 'typebox';
import { Compile } from 'typebox/compile';

const count = Type.Integer({ minimum: 0, maximum: 32 });
const closed = { additionalProperties: false };
const side = Type.Object({ views: count, unavailable: count }, closed);
const impactShape = Type.Object(
  {
    current: side,
    candidate: side,
    added: count,
    removed: count,
    changed: count,
    lost: count,
    recovered: count,
    unchanged: count,
    unverified: Type.Integer({ minimum: 0, maximum: 64 }),
  },
  closed,
);
const impact = Compile(impactShape);

// A proposal may expose a changed view for human review, but cannot lose a
// previously visible view or proceed with an incomplete comparison.
export function checkImpact(value: unknown) {
  if (
    !impact.Check(value) ||
    value.current.unavailable !== 0 ||
    value.candidate.unavailable !== 0 ||
    value.lost !== 0 ||
    value.removed !== 0 ||
    value.unverified !== 0 ||
    value.recovered !== 0 ||
    value.current.views !== value.changed + value.unchanged ||
    value.candidate.views !== value.current.views + value.added
  )
    throw new Error('Cannot verify all affected views.');
  return value;
}

const label = Type.String({
  minLength: 1,
  maxLength: 4096,
  pattern: '^[^\\u0000-\\u001F\\u007F]+$',
});
const part = Type.Object(
  {
    name: label,
    status: Type.Union([
      Type.Literal('added'),
      Type.Literal('removed'),
      Type.Literal('changed'),
      Type.Literal('affected'),
    ]),
  },
  closed,
);
const parts = Type.Array(part, { maxItems: 4000 });
const details = Compile(
  Type.Object(
    {
      summary: impactShape,
      views: Type.Array(
        Type.Object(
          {
            view: label,
            status: Type.Union([
              Type.Literal('added'),
              Type.Literal('changed'),
              Type.Literal('unchanged'),
            ]),
          },
          closed,
        ),
        { maxItems: 32 },
      ),
      types: parts,
      usages: parts,
    },
    closed,
  ),
);

export function checkImpactDetails(value: unknown) {
  if (!details.Check(value)) throw new Error('Invalid library impact.');
  const summary = checkImpact(value.summary);
  if (
    new Set(value.views.map((row) => row.view)).size !== value.views.length ||
    value.types.length + value.usages.length > 4000 ||
    [value.types, value.usages].some(
      (rows) => new Set(rows.map((row) => row.name)).size !== rows.length,
    ) ||
    (['added', 'changed', 'unchanged'] as const).some(
      (status) =>
        value.views.filter((row) => row.status === status).length !==
        summary[status],
    )
  )
    throw new Error('Inconsistent library impact.');
  return value;
}
