import { it, expect } from 'vitest';
import { checkPostconditions, readSemanticCommand } from './index';
import {
  connectionForEdit,
  connectionReplacement,
  validateConnectionEdit,
  verifyConnectionSplice,
  checkConnectionEditResult,
} from './connection-edit';
import {
  compatiblePorts,
  structuralPorts,
  validateConnection,
  validateCreation,
  type PortEndpoint,
} from './structure';
import type { ModelSnapshot } from '../project';
import type { EvaluatedView } from '../views';

const output: PortEndpoint = {
  usage: 'P::a',
  port: 'output',
  symbol: 'n0.0',
  type: 'P::Signal',
  direction: 'out',
};
const input: PortEndpoint = {
  usage: 'P::b',
  port: 'input',
  symbol: 'n1.0',
  type: 'P::Signal',
  direction: 'in',
};
const model: ModelSnapshot = {
  modelHash: 'model',
  diagnostics: [],
  elements: [
    { id: 'P', name: 'P', kind: 'partDef', ownerId: null },
    { id: 'D', name: 'D', kind: 'partDef', ownerId: null },
    { id: 'P::a', name: 'a', kind: 'partUsage', ownerId: 'P', typeId: 'D' },
    { id: 'P::b', name: 'b', kind: 'partUsage', ownerId: 'P', typeId: 'D' },
    {
      id: 'D::output',
      name: 'output',
      kind: 'portUsage',
      ownerId: 'D',
      typeId: 'P::Signal',
    },
    {
      id: 'D::input',
      name: 'input',
      kind: 'portUsage',
      ownerId: 'D',
      typeId: 'P::Signal',
    },
  ],
};
const view: EvaluatedView = {
  schemaVersion: 1,
  modelHash: 'model',
  view: 'V::structure',
  status: 'complete',
  renderStatus: 'available',
  diagnostics: [],
  artifact: {
    kind: 'interconnection',
    nodes: [
      {
        id: 'n0',
        name: 'a',
        kind: 'part',
        ports: [
          { id: 'n0.0', name: 'output', type: 'Signal', direction: 'out' },
        ],
      },
      {
        id: 'n1',
        name: 'b',
        kind: 'part',
        ports: [{ id: 'n1.0', name: 'input', type: 'Signal', direction: 'in' }],
      },
    ],
    edges: [],
  },
  correspondence: [
    {
      symbol: 'n0',
      subject: { id: 'a', qualifiedName: 'P::a' },
      context: ['a'],
    },
    {
      symbol: 'n0.0',
      subject: { id: 'out', qualifiedName: 'D::output' },
      context: ['a', 'out'],
    },
    {
      symbol: 'n1',
      subject: { id: 'b', qualifiedName: 'P::b' },
      context: ['b'],
    },
    {
      symbol: 'n1.0',
      subject: { id: 'in', qualifiedName: 'D::input' },
      context: ['b', 'in'],
    },
  ],
};
it('checks resolved type, explicit direction and usage identity independently of Toolkit acceptance', () => {
  expect(compatiblePorts(output, input)).toBe(true);
  expect(compatiblePorts(output, { ...input, direction: 'out' })).toBe(false);
  expect(compatiblePorts(output, { ...input, type: 'Different::Signal' })).toBe(
    false,
  );
  expect(
    compatiblePorts(
      { ...output, direction: 'inout' },
      { ...input, direction: 'inout' },
    ),
  ).toBe(true);
  expect(
    compatiblePorts(
      { ...output, direction: 'inout' },
      { ...output, direction: 'inout' },
    ),
  ).toBe(false);
});
it('resolves repeated declarations through their owning usage context and rejects ambiguous mappings', () => {
  expect(structuralPorts(model, view)).toEqual([output, input]);
  expect(structuralPorts(model, { ...view, modelHash: 'stale' })).toEqual([]);
  expect(
    structuralPorts(model, {
      ...view,
      correspondence: [...view.correspondence, view.correspondence[1]!],
    }),
  ).toEqual([input]);
});
it('requires an explicit common owner and distinct, compatible resolved endpoints', () => {
  const command = {
    kind: 'connectPorts' as const,
    view: view.view,
    owner: 'P',
    name: 'link',
    from: { usage: 'P::a', port: 'output' },
    to: { usage: 'P::b', port: 'input' },
  };
  expect(() => validateConnection(model, view, command)).not.toThrow();
  expect(() =>
    validateConnection(model, view, { ...command, to: command.from }),
  ).toThrow('directed');
  expect(() =>
    validateConnection(model, view, { ...command, owner: 'Other' }),
  ).toThrow('owner');
  expect(() =>
    validateCreation(model, {
      kind: 'createPart',
      owner: 'P',
      type: 'Unknown',
      name: 'x',
    }),
  ).toThrow('definition');
});
const declaration = 'connection feed connect a.output to b.input;';
const documents = [
  { name: 'assembly.sysml', text: '// Ω\n    ' + declaration + '\n' },
];
const offset = new TextEncoder().encode('// Ω\n    ').length;
const target = 'P::feed';
const linked: ModelSnapshot = {
  ...model,
  elements: [
    ...model.elements,
    { id: target, name: 'feed', ownerId: 'P', kind: 'connectionUsage' },
    { id: 'P::c', name: 'c', ownerId: 'P', kind: 'partUsage', typeId: 'D' },
  ],
};
const connectionView: EvaluatedView = {
  ...view,
  artifact: {
    ...view.artifact!,
    nodes: [
      ...view.artifact!.nodes,
      {
        ...view.artifact!.nodes[1]!,
        id: 'n2',
        name: 'c',
        ports: [{ ...view.artifact!.nodes[1]!.ports![0]!, id: 'n2.0' }],
      },
    ],
    edges: [
      {
        kind: 'connection',
        from: 'n0',
        to: 'n1',
        fromPort: 'n0.0',
        toPort: 'n1.0',
        label: 'feed',
      },
    ],
  },
  correspondence: [
    ...view.correspondence,
    {
      symbol: 'n2',
      subject: { id: 'c', qualifiedName: 'P::c' },
      context: ['c'],
    },
    {
      symbol: 'n2.0',
      subject: { id: 'in', qualifiedName: 'D::input' },
      context: ['c', 'in'],
    },
    {
      symbol: 'edge:0',
      subject: {
        id: 'feed',
        qualifiedName: target,
        origin: { file: 'assembly.sysml', offset, length: declaration.length },
      },
      context: [],
    },
  ],
};
const move = {
  kind: 'editConnection',
  view: view.view,
  owner: 'P',
  name: 'feed',
  from: { usage: 'P::a', port: 'output' },
  to: { usage: 'P::b', port: 'input' },
  change: { end: 'to', usage: 'P::c', port: 'input' },
} as const;
const remove = { ...move, change: 'remove' } as const;

it('binds a named connection to both original usages before changing one endpoint', () => {
  expect(readSemanticCommand(move)).toEqual(move);
  expect(readSemanticCommand(remove)).toEqual(remove);
  expect(() =>
    readSemanticCommand({ ...move, change: 'remove', text: '' }),
  ).toThrow();
  const existing = connectionForEdit(linked, connectionView, target);
  expect(existing?.to.usage).toBe('P::b');
  expect(() =>
    validateConnectionEdit(linked, connectionView, move),
  ).not.toThrow();
  for (const bad of [
    { ...move, to: { ...move.to, usage: 'P::c' } },
    { ...remove, to: { ...move.to, usage: 'P::c' } },
    { ...remove, from: { ...move.from, usage: 'P::c' } },
    { ...move, change: { ...move.change, usage: 'P::b' } },
    { ...move, change: { ...move.change, usage: 'P::a', port: 'output' } },
  ])
    expect(() => validateConnectionEdit(linked, connectionView, bad)).toThrow();
  expect(() =>
    checkConnectionEditResult(linked, connectionView, move),
  ).toThrow();
  expect(() =>
    checkConnectionEditResult(linked, connectionView, remove),
  ).toThrow();
  expect(() => checkPostconditions(linked, linked, remove)).toThrow();
  expect(() =>
    checkPostconditions(
      linked,
      {
        ...linked,
        elements: linked.elements.filter((item) => item.id !== target),
      },
      remove,
    ),
  ).not.toThrow();
  expect(() =>
    checkPostconditions(
      linked,
      {
        ...linked,
        elements: linked.elements.map((item) =>
          item.id === 'P::c' ? { ...item, typeId: 'Other' } : item,
        ),
      },
      move,
    ),
  ).toThrow();
});

it('preserves the other endpoint and whitespace, refusing comments or unreviewed changes', () => {
  const edited = 'connection  feed connect P::a.output   to b.input ;';
  const unit = 'assembly.sysml';
  const source = (text: string) => [{ name: unit, text }];
  const owner = { unit, id: target, start: 0, end: edited.length };
  const location = { file: unit, offset: 0, length: edited.length };
  const expected = edited.replace('b.input', 'P::c.input');
  expect(connectionReplacement(source(edited), owner, move)).toBe(expected);
  const review = (text: string) =>
    verifyConnectionSplice(
      source(edited),
      {
        beforeHash: '0'.repeat(64),
        afterHash: '1'.repeat(64),
        owner,
        splices: [{ unit, start: 0, end: edited.length, text }],
      },
      move,
      location,
    );
  expect(() => review(expected)).not.toThrow();
  expect(() => review(expected.replace('P::a.output', 'a.output'))).toThrow();
  expect(() => review(expected + ' // added')).toThrow();
  const annotated = edited.replace(' connect ', ' /* note */ connect ');
  for (const command of [move, remove])
    expect(() =>
      connectionReplacement(
        source(annotated),
        { ...owner, end: annotated.length },
        command,
      ),
    ).toThrow(/Only plain/);
});

it('limits removal to the exact engine origin and optional surrounding line whitespace', () => {
  const location = validateConnectionEdit(linked, connectionView, remove);
  const scope = {
    unit: location.file,
    id: target,
    start: offset,
    end: offset + declaration.length,
  };
  const splice = {
    unit: scope.unit,
    start: offset - 4,
    end: scope.end + 1,
    text: '',
  };
  const evidence = {
    beforeHash: '0'.repeat(64),
    afterHash: '1'.repeat(64),
    owner: scope,
    splices: [splice],
  };
  expect(() =>
    verifyConnectionSplice(documents, evidence, remove, location),
  ).not.toThrow();
  for (const invalid of [
    { ...evidence, owner: { ...scope, id: 'P::other' } },
    { ...evidence, owner: { ...scope, start: offset + 1 } },
    { ...evidence, splices: [{ ...splice, start: 0 }] },
    { ...evidence, splices: [{ ...splice, text: '// hidden' }] },
    { ...evidence, splices: [splice, splice] },
  ])
    expect(() =>
      verifyConnectionSplice(documents, invalid, remove, location),
    ).toThrow();
  expect(() =>
    verifyConnectionSplice(
      [
        {
          ...documents[0]!,
          text: documents[0]!.text.replace('b.input', 'c.input'),
        },
      ],
      evidence,
      remove,
      location,
    ),
  ).toThrow();
});
