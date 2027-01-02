import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readTransferHistory } from './flexo-transfer-history.mjs';
import { maxTransferSteps } from '../src/lib/workbench/entry/drawing-source.ts';

const id = (n) => '11111111-2222-4333-8444-' + String(n).padStart(12, '0');
const target = { project: id(10), branch: id(11), commit: id(0) };
const revision = (n, parent = n - 1) => ({
  '@id': id(n),
  '@type': 'Commit',
  owningProject: { '@id': target.project },
  previousCommit: { '@id': id(parent) },
});
function reader(extra = {}) {
  const reads = [];
  return {
    reads,
    history: async (commit) => {
      reads.push(commit);
      return extra[commit] ?? revision(Number(commit.slice(-1)));
    },
  };
}
test('checks a bounded linear history in reverse and returns chronological commits', async () => {
  for (let n = 1; n <= maxTransferSteps; n++) {
    const { reads, history } = reader();
    const chain = await readTransferHistory(target, id(n), history);
    assert.deepEqual(
      chain.map((c) => c['@id']),
      Array.from({ length: n }, (_, i) => id(i + 1)),
    );
    assert.deepEqual(
      reads,
      chain.toReversed().map((c) => c['@id']),
    );
  }
});
test('refuses long, cyclic, unrelated or ambiguous histories', async () => {
  const depth = maxTransferSteps + 1;
  const long = reader();
  await assert.rejects(readTransferHistory(target, id(depth), long.history));
  assert.equal(long.reads.length, maxTransferSteps);
  for (const wrong of [
    revision(1, 2),
    revision(1, 1),
    revision(3),
    null,
    { ...revision(1), previousCommit: null },
    { ...revision(1), previousCommit: { '@id': '../other' } },
    { ...revision(1), previousCommit: [{ '@id': id(0) }] },
    { ...revision(1), owningProject: { '@id': id(9) } },
    { ...revision(1), '@type': 'Branch' },
  ]) {
    const calls = [];
    await assert.rejects(
      readTransferHistory(target, id(2), async (commit) => {
        calls.push(commit);
        return commit === id(2) ? revision(2) : wrong;
      }),
    );
    assert.deepEqual(calls, [id(2), id(1)]);
  }
});
test('a repeated UUID in another case is rejected before fetching it again', async () => {
  const { reads, history } = reader({
    [id('A')]: revision('A', 'b'),
    [id('b')]: revision('b', 'a'),
    [id('a')]: revision('a', 0),
  });
  await assert.rejects(readTransferHistory(target, id('A'), history));
  assert.deepEqual(reads, [id('A'), id('b')]);
});

test('the checkpoint UUID cannot also occur as the head or an intermediate commit', async () => {
  const base = { ...target, commit: id('a') };
  for (const [head, expected] of [
    ['A', []],
    ['C', [id('C')]],
  ]) {
    const { reads, history } = reader({
      [id('C')]: revision('C', 'A'),
      [id('A')]: revision('A', 'b'),
      [id('b')]: revision('b', 'a'),
    });
    await assert.rejects(readTransferHistory(base, id(head), history));
    assert.deepEqual(reads, expected);
  }
});

test('valid mixed-case commit IDs keep their original spelling', async () => {
  const { reads, history } = reader({
    [id('A')]: revision('A', 'b'),
    [id('b')]: revision('b', 'C'),
  });
  const result = await readTransferHistory(
    { ...target, commit: id('C') },
    id('A'),
    history,
  );
  assert.deepEqual(reads, [id('A'), id('b')]);
  assert.deepEqual(
    result.map((c) => c['@id']),
    [id('b'), id('A')],
  );
});

test('unchanged or malformed heads never cause a request', async () => {
  const { reads, history } = reader();
  for (const head of [target.commit, '/foo', undefined])
    await assert.rejects(readTransferHistory(target, head, history));
  assert.deepEqual(reads, []);
});
