import { test, expect } from 'vitest';
import {
  transferSequence,
  maxTransferSteps,
  maxHistoryPages,
} from './drawing-source';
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
test('verified history can span full pages without relaxing the single request limit', () => {
  const count = maxHistoryPages * maxTransferSteps;
  const steps = Array.from({ length: count }, (_, i) => source('p' + i));
  const local = source('apple', 'Vine');
  expect(transferSequence(base, local, steps)).toBeUndefined();
  expect(transferSequence(base, local, steps, 'verified-history')).toEqual({
    kind: 'independent',
    text: source('p' + (count - 1), 'Vine'),
  });
  expect(
    transferSequence(
      base,
      local,
      [...steps, source('last')],
      'verified-history',
    ),
  ).toBeUndefined();
});

test('verified history keeps conflicts and superseded edits across a page boundary', () => {
  const local = source('apple', 'Tree', 12);
  const rest = ['a', 'b', 'c', 'd'].map((name) => source(name, 'Tree', 11));
  expect(
    transferSequence(
      base,
      local,
      [source('apple', 'Tree', 11), ...rest],
      'verified-history',
    ),
  ).toEqual({ kind: 'conflict', text: source('d', 'Tree', 12) });
  expect(
    transferSequence(
      base,
      local,
      [local, source('apple', 'Tree', 11), ...rest],
      'verified-history',
    ),
  ).toBeUndefined();
});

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
