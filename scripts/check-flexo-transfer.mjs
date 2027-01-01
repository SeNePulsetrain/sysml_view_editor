// Opt-in proof with the local converter and the pinned Toolkit. No Flexo
// credentials or repository access are needed.
import assert from 'node:assert/strict';
import { localConverter } from './flexo-convert.mjs';
import { inspectSeed } from './flexo-import.mjs';
import { prepareStructure } from './flexo-structure.mjs';
import { previewTransfer } from './flexo-transfer.mjs';

const seed = `package Orchard {
    part def Plot {
        part apple : Orchard::Tree;
        attribute width = 8;
    }
    part def Tree;
    part def Vine;
}
`;
const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const target = { project: id(1), branch: id(2) };
const base = { head: id(3), tag: '"old"' };
const version = { head: id(4), tag: '"new"' };
const history = {
  '@id': version.head,
  '@type': 'Commit',
  owningProject: { '@id': target.project },
  previousCommit: { '@id': base.head },
};

function snapshot(plan, commit) {
  const { elements, notation } = plan.expected;
  return {
    ...target,
    commit,
    elements: elements.toReversed(),
    text: notation,
    count: elements.length,
    pages: 3,
  };
}

const value = (n) => (s) => s.replace('width = 8', 'width = ' + n);
const rename = (n) => (s) => s.replace('part apple', 'part ' + n);
const retype = (s) => s.replace('Orchard::Tree', 'Orchard::Vine');
const append = (line) => (s) =>
  s.replace('    }', '        ' + line + '\n    }');
const definition = (s) =>
  s.replace('    part def Vine;', '    part def Vine;\n    part def Bush;');

async function run() {
  const initial = await inspectSeed(seed, localConverter);
  const before = {
    ...snapshot(initial, base.head),
    originalNames: initial.originalNames,
    editable: seed,
  };
  const plans = new Map();
  async function prepare(change) {
    const text = change(seed);
    if (!plans.has(text))
      plans.set(text, await prepareStructure(before, text, localConverter));
    return plans.get(text);
  }
  async function review(rejected, after) {
    return previewTransfer(
      before,
      rejected,
      base,
      version,
      after,
      [history],
      localConverter,
    );
  }
  for (const [name, local, remote, kind, result] of [
    ['different values', value(13), value(11), 'conflict', value(13)],
    ['same value', value(13), value(13), 'same', value(13)],
    [
      'remote rename',
      value(0),
      rename('pear'),
      'independent',
      (s) => value(0)(rename('pear')(s)),
    ],
    [
      'remote value',
      rename('pear'),
      value(0),
      'independent',
      (s) => value(0)(rename('pear')(s)),
    ],
    [
      'competing names',
      rename('pear'),
      rename('plum'),
      'conflict',
      rename('pear'),
    ],
    [
      'remote type',
      rename('pear'),
      retype,
      'independent',
      (s) => retype(rename('pear')(s)),
    ],
    [
      'remote name and local type',
      retype,
      rename('pear'),
      'independent',
      (s) => retype(rename('pear')(s)),
    ],
    [
      'add definition',
      definition,
      value(11),
      'independent',
      (s) => definition(value(11)(s)),
    ],
    [
      'remote definition',
      value(11),
      definition,
      'independent',
      (s) => definition(value(11)(s)),
    ],
    [
      'remote attribute',
      value(11),
      append('attribute height = 4;'),
      'independent',
      (s) => append('attribute height = 4;')(value(11)(s)),
    ],
    [
      'remote part',
      value(11),
      append('part plum : Orchard::Tree;'),
      'independent',
      (s) => append('part plum : Orchard::Tree;')(value(11)(s)),
    ],
    [
      'name collision',
      rename('pear'),
      append('part pear : Orchard::Tree;'),
      undefined,
      undefined,
    ],
  ]) {
    console.log('Checking', name);
    const rejected = await prepare(local),
      changed = await prepare(remote);
    const { next, transfer } = await review(
      rejected,
      snapshot(changed, version.head),
    );
    assert.equal(next.editable, remote(seed));
    assert.equal(transfer?.kind, kind);
    assert.equal(transfer?.text, result?.(seed));
    console.log('PASS', name);
  }
  const rejected = await prepare(value(13));
  const after = snapshot(await prepare(value(11)), version.head);
  await assert.rejects(
    review({ ...rejected, element: id(99) }, after),
    /different element/,
  );
  const modified = structuredClone(after);
  modified.elements[0].extra = 'unexpected';
  await assert.rejects(review(rejected, modified), /complete Flexo projection/);
  console.log('PASS changed element identity and hidden field refused');
  await checkHistory(before, await prepare(rename('pear')));
}
async function checkHistory(before, localRename) {
  const paths = [before];
  const commits = [];
  for (const [index, text] of [
    rename('plum')(seed),
    rename('plum')(retype(seed)),
    value(11)(rename('plum')(retype(seed))),
    value(11)(rename('cherry')(retype(seed))),
  ].entries()) {
    const last = paths.at(-1);
    const plan = await prepareStructure(last, text, localConverter);
    const commit = id(index + 4);
    paths.push({
      ...snapshot(plan, commit),
      editable: text,
      originalNames: plan.originals,
    });
    commits.push({
      ...history,
      '@id': commit,
      previousCommit: { '@id': last.commit },
    });
  }
  const last = paths.at(-1);
  const load = async (commit) => paths.find((item) => item.commit === commit);
  const multiple = async (read) =>
    previewTransfer(
      before,
      localRename,
      base,
      { ...version, head: last.commit },
      last,
      commits,
      localConverter,
      read,
    );
  const full = await multiple(load);
  assert.deepEqual(full.transfer, {
    kind: 'conflict',
    text: value(11)(rename('pear')(retype(seed))),
  });
  assert.deepEqual(
    full.intermediate,
    paths
      .slice(1, -1)
      .map(({ commit, editable }) => ({ commit, text: editable })),
  );
  assert.equal(full.next.editable, last.editable);
  await assert.rejects(
    multiple(async (commit) => {
      const snapshot = structuredClone(await load(commit));
      if (commit === paths[2].commit) snapshot.elements[0].extra = 'unexpected';
      return snapshot;
    }),
    /complete Flexo projection/,
  );
  await assert.rejects(
    multiple(async () => last),
    /equal/,
  );
  console.log(
    'PASS four verified changes, competing names and intermediate tampering',
  );
}
if (import.meta.main) await run();
