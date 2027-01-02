import Type, { type Static } from 'typebox';
import { validator } from '../../contracts/validation.ts';
import { ViewPresentationSchema } from '../../workspace/views/presentation-schema.ts';
import { parseStructure, identifier } from './drawing-source.ts';

const closed = { additionalProperties: false };
const id = Type.String({
  pattern: '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$',
});
const sequence = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
export const LayoutKindSchema = Type.Union([
  Type.Literal('structure'),
  Type.Literal('overview'),
  Type.Literal('package'),
]);
const key = Type.Object(
  {
    project: id,
    branch: id,
    commit: id,
    owner: Type.String({ pattern: identifier.source }),
    kind: LayoutKindSchema,
  },
  closed,
);

export type LayoutKey = Static<typeof key>;
export const readLayoutKey = validator(key, 'Invalid layout key');
export const readLayoutRequest = validator(
  Type.Object(
    {
      base: sequence,
      presentation: ViewPresentationSchema,
    },
    closed,
  ),
  'Invalid layout request',
);
const readRevision = validator(
  Type.Object(
    {
      ...key.properties,
      version: sequence,
      latest: sequence,
      presentation: Type.Union([ViewPresentationSchema, Type.Null()]),
    },
    closed,
  ),
  'Invalid layout revision',
);
export type LayoutRevision = ReturnType<typeof readRevision>;

export function layoutDefinition(
  text: string,
  choice: Pick<LayoutKey, 'owner' | 'kind'>,
) {
  const model = parseStructure(text);
  const whole = choice.kind === 'package';
  if (
    !model ||
    (whole
      ? model.packageName !== choice.owner
      : !model.owners.includes(choice.owner))
  )
    throw new Error(
      whole
        ? 'Choose the current package.'
        : 'Choose a definition in the current model.',
    );
  const container =
    model.packageName === 'SharedViews' ? 'LocalViews' : 'SharedViews';
  const type =
    choice.kind === 'structure' ? 'InterconnectionView' : 'GeneralView';
  const scope = whole
    ? model.packageName
    : model.packageName + '::' + choice.owner;
  const name = whole ? 'packageOverview' : choice.kind;
  const viewText = `package ${container} {
    private import StandardViewDefinitions::*;
    view ${name} : ${type} { expose ${scope}; }
}
`;
  return {
    view: container + '::' + name,
    documents: [
      { name: 'generated.sysml', text },
      { name: 'views.sysml', text: viewText },
    ],
  };
}

export function checkedLayout(
  value: unknown,
  expected: LayoutKey,
  sourceHash: string,
) {
  const data = readRevision(value);
  const layout = data.presentation;
  if (
    data.project !== expected.project ||
    data.branch !== expected.branch ||
    data.commit !== expected.commit ||
    data.owner !== expected.owner ||
    data.kind !== expected.kind ||
    data.version > data.latest ||
    (data.version === 0) !== (layout === null) ||
    (data.version === 0 && data.latest !== 0)
  )
    throw new Error('Layout revision mismatch.');
  if (layout) {
    const ids = Object.keys(layout.positions);
    if (
      layout.sourceHash !== sourceHash ||
      !/^[0-9a-f]{64}$/.test(layout.modelHash) ||
      !ids.length ||
      ids.length > 256 ||
      ids.some((name) => !/^n[0-9]{1,6}$/.test(name))
    )
      throw new Error('Layout and source do not match.');
  }
  return data;
}
