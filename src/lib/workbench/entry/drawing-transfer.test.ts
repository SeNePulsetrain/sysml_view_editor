import { expect, test } from 'vitest';
import { transferChange } from './drawing-source';

const seed = `package Orchard {
    part def Plot {
        part apple : Orchard::Tree;
        attribute width = 8;
    }
    part def Tree;
    part def Vine;
}
`;
const width = (s: string, n: number) => s.replace('width = 8', 'width = ' + n);
const name = (s: string, n: string) => s.replace('part apple', 'part ' + n);
const type = (s: string) => s.replace('Orchard::Tree', 'Orchard::Vine');
const append = (s: string, line: string) =>
  s.replace('    }', '        ' + line + '\n    }');

test('stages one edit on an independent change and retains the original type spelling', () => {
  const other = name(seed, 'pear');
  expect(transferChange(seed, width(seed, 0), other)).toEqual({
    kind: 'independent',
    text: width(other, 0),
  });
  expect(transferChange(seed, other, width(seed, 42))).toEqual({
    kind: 'independent',
    text: width(other, 42),
  });
});
test('distinguishes an explicit same-field choice from an already shared value', () => {
  expect(transferChange(seed, width(seed, 13), width(seed, 11))).toEqual({
    kind: 'conflict',
    text: width(seed, 13),
  });
  expect(transferChange(seed, width(seed, 11), width(seed, 11))).toEqual({
    kind: 'same',
    text: width(seed, 11),
  });
  expect(transferChange(seed, name(seed, 'pear'), name(seed, 'berry'))).toEqual(
    { kind: 'conflict', text: name(seed, 'pear') },
  );
});
test('a type and a name on the same part can move independently', () => {
  const renamed = name(seed, 'pear'),
    retyped = type(seed);
  for (const [a, b] of [
    [renamed, retyped],
    [retyped, renamed],
  ] as const)
    expect(transferChange(seed, a, b)).toEqual({
      kind: 'independent',
      text: type(renamed),
    });
});
test('keeps new declarations and local reference spelling in a transferred addition', () => {
  const changed = width(seed, 22);
  for (const declaration of [
    'part plum : Tree;',
    'part plum : Orchard::Tree;',
    'attribute height = 11;',
  ]) {
    expect(transferChange(seed, append(seed, declaration), changed)).toEqual({
      kind: 'independent',
      text: append(changed, declaration),
    });
  }
  const more = seed.replace(
    '    part def Vine;',
    '    part def Vine;\n    part def Bush;',
  );
  expect(transferChange(seed, more, changed)).toEqual({
    kind: 'independent',
    text: width(more, 22),
  });
});
test('rejects name collisions, malformed models and ambiguous changes on either side', () => {
  const local = name(seed, 'pear');
  for (const bad of [
    seed,
    seed + ' ',
    width(type(seed), 10),
    seed.replace('Orchard {', 'Others {'),
    append(seed, 'part pear : Tree;'),
  ]) {
    expect(transferChange(seed, local, bad)).toBeUndefined();
    expect(transferChange(seed, bad, local)).toBeUndefined();
  }
});
test('uses the owner as well as the member name', () => {
  const nested = seed.replace(
    '    part def Tree;',
    '    part def Tree {\n        attribute width = 8;\n    }',
  );
  const remote = nested.replace(
    'Tree {\n        attribute width = 8',
    'Tree {\n        attribute width = 18',
  );
  expect(transferChange(nested, width(nested, 0), remote)).toEqual({
    kind: 'independent',
    text: width(remote, 0),
  });
});
