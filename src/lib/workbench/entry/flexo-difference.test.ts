import { expect, test } from 'vitest';
import { sourceDifference } from './flexo-difference';

test('normalizes Windows line endings and preserves a missing final newline', () => {
  expect(sourceDifference('a\r\nb\r\n', 'a\nb\n')).toBeNull();
  expect(sourceDifference('a\nb', 'a\nb\n')).toEqual({
    line: 2,
    start: 2,
    local: 'b',
    remote: 'b\n',
  });
});
test('retains the complete changed declaration and excludes shared lines', () => {
  expect(sourceDifference('a\nbbb\nc\nd\n', 'a\nabb\nc\nd\n')).toEqual({
    line: 2,
    start: 2,
    local: 'bbb\n',
    remote: 'abb\n',
  });
  expect(sourceDifference('a\nb\nc\nd\ne', 'a\nx\nc\ny\ne')).toEqual({
    line: 2,
    start: 2,
    local: 'b\nc\nd\n',
    remote: 'x\nc\ny\n',
  });
});
test('insertions and deletions at either edge keep repeated lines aligned', () => {
  expect(sourceDifference('a\nb\n', 'b\n')).toEqual({
    line: 1,
    start: 0,
    local: 'a\n',
    remote: '',
  });
  expect(sourceDifference('a\n', 'a\na\n')).toEqual({
    line: 2,
    start: 2,
    local: '',
    remote: 'a\n',
  });
  expect(sourceDifference('a\nb\n', 'a\n\nb\n')).toEqual({
    line: 2,
    start: 2,
    local: '',
    remote: '\n',
  });
});
