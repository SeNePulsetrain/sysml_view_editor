import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editableSource, previewTransfer } from './flexo-transfer.mjs';

const text =
  'package Orchard {\n    part def Plot {\n        attribute width = 8;\n    }\n}\n';
const line = (type, index, value, end, tail) => ({
  '@type': type,
  'sysx:sourceText': value + '\n',
  'sysx:sourceLine': index,
  'sysx:sourceEndLine': end ?? index,
  'sysx:hasBody': end !== undefined,
  ...(tail === undefined ? {} : { 'sysx:sourceTail': tail + '\n' }),
});
const elements = [
  line('Package', 1, 'package Orchard {', 5, '}'),
  line('PartDefinition', 2, '    part def Plot {', 4, '    }'),
  line('AttributeUsage', 3, '        attribute width = 8;'),
  { '@type': 'LiteralInteger', 'sysx:sourceLine': 3, 'sysx:sourceText': '8' },
];
test('reconstructs the editable declaration order independently of page order', () => {
  assert.equal(editableSource(elements.toReversed()), text);
});
test('refuses duplicate, incomplete or injected lines and unbounded coordinates', () => {
  for (const bad of [
    elements.slice(0, 2),
    elements.concat(elements[2]),
    elements.map((e, i) =>
      i === 1 ? { ...e, 'sysx:sourceTail': undefined } : e,
    ),
    elements.map((e, i) =>
      i === 2
        ? {
            ...e,
            'sysx:sourceText':
              '        attribute width = 8;\n        attribute extra = 1;\n',
          }
        : e,
    ),
    elements.map((e, i) =>
      i === 2 ? { ...e, 'sysx:sourceLine': Number.MAX_SAFE_INTEGER } : e,
    ),
    elements.map((e, i) => (i === 0 ? { ...e, 'sysx:sourceEndLine': NaN } : e)),
  ])
    assert.throws(() => editableSource(bad));
});
const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const target = { project: id(1), branch: id(2) };
const base = { head: id(3), tag: '"old"' };
const version = { head: id(4), tag: '"new"' };
const before = { ...target, commit: base.head, editable: text };
const history = {
  '@id': version.head,
  '@type': 'Commit',
  owningProject: { '@id': target.project },
  previousCommit: { '@id': base.head },
};
test('a transfer preview rejects repeated UUIDs across the full path before reading graphs', async () => {
  for (const names of [
    ['A', 'b', 'a'],
    ['A', 'b', 'c', 'B'],
    ['A', 'b', 'a', 'd'],
  ]) {
    const ids = names.map(id);
    const start = ids[0],
      end = ids.at(-1);
    const changes = ids.slice(1).map((commit, i) => ({
      ...history,
      '@id': commit,
      previousCommit: { '@id': ids[i] },
    }));
    const reads = [];
    await assert.rejects(
      previewTransfer(
        { ...before, commit: start },
        null,
        { ...base, head: start },
        { ...version, head: end },
        { ...target, commit: end, elements },
        changes,
        { compile: () => assert.fail('unexpected conversion') },
        async (commit) => {
          reads.push(commit);
          throw new Error('unexpected graph read');
        },
      ),
      /Repeated commit/,
    );
    assert.deepEqual(reads, []);
  }
});

test('rejects unverified branch movements before consulting a converter', async () => {
  const converter = {
    compile() {
      assert.fail('unexpected conversion');
    },
  };
  const observed = { ...target, commit: version.head, elements };
  for (const [head, graph, commit] of [
    [{ ...version, tag: base.tag }, observed, history],
    [version, { ...observed, commit: id(10) }, history],
    [version, { ...observed, project: id(9) }, history],
    [version, { ...observed, branch: id(8) }, history],
    [version, observed, { ...history, previousCommit: { '@id': id(7) } }],
    [version, observed, { ...history, owningProject: { '@id': id(8) } }],
  ])
    await assert.rejects(
      previewTransfer(
        before,
        { text, element: id(6) },
        base,
        head,
        graph,
        [commit],
        converter,
      ),
      /Unexpected change history|Branch mismatch/,
    );
});
