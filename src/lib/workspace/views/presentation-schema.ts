import Type from 'typebox';
const closed = { additionalProperties: false };
export const PointSchema = Type.Object(
  {
    x: Type.Number({ minimum: -1e7, maximum: 1e7 }),
    y: Type.Number({ minimum: -1e7, maximum: 1e7 }),
  },
  closed,
);
export const ViewPresentationSchema = Type.Object(
  {
    sourceHash: Type.String({ pattern: '^[a-f0-9]{64}$' }),
    modelHash: Type.String(),
    positions: Type.Record(Type.String(), PointSchema),
  },
  closed,
);
