import { test, expect } from 'vitest';
import { transferSequence, maxTransferSteps } from './drawing-source';
const source = (name = 'apple', type = 'Tree', width = 8) => `package Orchard {
    part def Plot {
        part ${name} : Orchard::${type};
        attribute width = ${width};
    }
    part def Tree;
    part def Vine;
}
`;
const base = source();
test('a later independent edit never hides an earlier conflict', () => {
  const local = source('pear');
  const steps = [
    source('plum'),
    source('plum', 'Vine'),
    source('plum', 'Vine', 11),
  ];
  expect(transferSequence(base, local, steps)).toEqual({
    kind: 'conflict',
    text: source('pear', 'Vine', 11),
  });
});
test('a retype follows successive renames and retains changes to other fields', () => {
  const steps = [source('pear'), source('plum'), source('plum', 'Tree', 11)];
  expect(transferSequence(base, source('apple', 'Vine'), steps)).toEqual({
    kind: 'independent',
    text: source('plum', 'Vine', 11),
  });
});
test('the last change can make the local edit redundant', () => {
  const local = source('pear');
  const steps = [source('plum'), source('pear')];
  expect(transferSequence(base, local, steps)).toEqual({
    kind: 'same',
    text: local,
  });
});
test('an edit applied and then superseded is never silently reinstated', () => {
  const local = source('pear');
  expect(
    transferSequence(base, local, [local, source('plum')]),
  ).toBeUndefined();
});
test('a zero, invalid, repeated or excessive sequence is unsafe', () => {
  for (const steps of [
    [],
    [base],
    [source('plum'), source('plum')],
    [source('pear', 'Vine')],
    Array.from({ length: maxTransferSteps + 1 }, (_, i) => source('p' + i)),
  ])
    expect(
      transferSequence(base, source('apple', 'Vine'), steps),
    ).toBeUndefined();
});
