import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkReconnect, wiringNames } from './flexo-reconnect-graph.mjs';
import { createWiringTools } from './flexo-reconnect.mjs';
import { localConverter, nativeConverter } from './flexo-convert.mjs';

const defaults = ['Wiring', 'Canvas', 'Dot', 'wire', 'left', 'right', 'spare'];
const custom = [
  'Workshop',
  'Bench',
  'Station',
  'route',
  'sender',
  'sink',
  'distantPeer',
];
const ref = (n) => ({
  '@id': '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
});

function fixture(names, changed) {
  const { packageName, owner, name, source, original, replacement } = names;
  const target = changed ? replacement : original;
  const path = packageName + '::' + owner + '::';
  const part = (n, member) => ({
    ...ref(n),
    '@type': 'PartUsage',
    qualifiedName: path + member,
  });
  const end = (n, member) => ({
    ...ref(n),
    '@type': 'ReferenceUsage',
    ownedRelationship: [ref(n + 1)],
    'sysx:sourceText': member,
  });
  const subsetting = (n, member) => ({
    ...ref(n + 1),
    '@type': 'ReferenceSubsetting',
    owningRelatedElement: ref(n),
    subsettingFeature: ref(n),
    referencedFeature: member,
    general: member,
    subsettedFeature: member,
    target: [member],
    relatedElement: [ref(n), member],
  });
  const dest = ref(changed ? 3 : 2);
  const text = `        connection ${name} connect ${source} to ${target};\n`;
  return [
    part(1, source),
    part(2, original),
    part(3, replacement),
    {
      ...ref(4),
      '@type': 'ConnectionUsage',
      qualifiedName: path + name,
      connectorEnd: [ref(5), ref(7)],
      source: [ref(1)],
      target: [dest],
      targetFeature: [dest],
      relatedElement: [ref(1), dest],
      relatedFeature: [ref(1), dest],
      'sysx:sourceText': text,
      'sysx:sourceEndColumn': text.length,
    },
    end(5, source),
    subsetting(5, ref(1)),
    end(7, target),
    subsetting(7, dest),
  ];
}

test('reconnect binds the exact usage and anonymous end across different target lengths', () => {
  for (const names of [defaults, custom]) {
    const config = wiringNames(names);
    const before = fixture(config, false);
    const after = fixture(config, true);
    const result = checkReconnect(before, after.toReversed(), config);
    assert.equal(result.element, ref(4)['@id']);
    assert.equal(result.end, ref(7)['@id']);
    assert.equal(result.link, ref(8)['@id']);
    assert.deepEqual(before, fixture(config, false));
  }
});

test('reject a hidden second edit, substituted identity, wrong end or incomplete projection', () => {
  const names = wiringNames(custom);
  const before = fixture(names, false),
    after = fixture(names, true);
  for (const candidate of [
    after.with(0, { ...after[0], hidden: true }),
    after.with(3, { ...after[3], ...ref(17) }),
    after.with(3, { ...after[3], connectorEnd: [ref(7), ref(5)] }),
    after.with(3, { ...after[3], source: [ref(2)] }),
    after.with(3, { ...after[3], 'sysx:sourceEndColumn': 1 }),
    after.with(5, { ...after[5], referencedFeature: ref(2) }),
    after.with(7, { ...after[7], referencedFeature: ref(2) }),
    after.slice(0, -1),
  ])
    assert.throws(() => checkReconnect(before, candidate, names));
});

test('reject unbounded source or ambiguous identifiers before conversion or any service call', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail());
  const compile = t.mock.fn(() => assert.fail());
  for (const input of [
    [],
    defaults.slice(1),
    [...custom, 'extra'],
    custom.with(0, 'X; package Y'),
    custom.with(1, 'x::y'),
    custom.with(2, 'x'.repeat(65)),
    custom.with(3, {}),
    custom.with(4, custom[5]),
    custom.with(5, null),
    custom.with(6, ''),
  ]) {
    await assert.rejects(
      createWiringTools({}, { compile }, input),
      /identifiers/,
    );
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(compile.mock.callCount(), 0);
});

test('native and mirrored completion metadata use separate exact representations', async (t) => {
  let fields;
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      fromFormat: 'sysml',
      toFormat: 'api-json',
      content: JSON.stringify([fields]),
    }),
  );
  fields = { 'sysx:completedProperties': ['usage', 'name'] };
  assert.deepEqual(await nativeConverter.compile('example'), [fields]);
  assert.deepEqual(await localConverter.compile('example'), [
    {
      completedProperties: ['usage', 'name'],
      'sysx:completedProperties': ['name', 'usage'],
    },
  ]);
  for (const malformed of [
    {},
    { 'sysx:completedProperties': ['usage', 'usage'] },
    { ...fields, completedProperties: ['usage', 'name'] },
  ]) {
    fields = malformed;
    for (const converter of [nativeConverter, localConverter])
      await assert.rejects(converter.compile('example'), /metadata/);
  }
});
