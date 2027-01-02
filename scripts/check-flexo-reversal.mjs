// Opt-in converter and Toolkit round trip. No Flexo access or write ticket.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { localConverter } from './flexo-convert.mjs';
import { inspectSeed } from './flexo-import.mjs';
import { prepareStructure, verifyReversal } from './flexo-structure.mjs';

const seed = `package Orchard {
    part def Plot {
        part apple : Orchard::Tree;
        attribute width = 8;
    }
    part def Tree;
    part def Vine;
}
`;

// The isolated lab may publish the converter on an ephemeral loopback
// port. Keep the production client on its fixed address.
const [port, ...extra] = process.argv.slice(2);
if (port !== undefined) {
  assert.ok(
    !extra.length && /^[1-9][0-9]{0,4}$/.test(port) && Number(port) <= 65535,
  );
  const native = globalThis.fetch;
  mock.method(globalThis, 'fetch', (address, init) => {
    const target = new URL(address);
    assert.equal(
      target.href,
      'http://127.0.0.1:5182/sysml.SysMLService/Convert',
    );
    target.port = port;
    return native(target, init);
  });
}

const initial = await inspectSeed(seed, localConverter);
const { elements, notation } = initial.expected;
const before = {
  project: '00000000-0000-4000-8000-000000000001',
  branch: '00000000-0000-4000-8000-000000000002',
  commit: '00000000-0000-4000-8000-000000000003',
  editable: seed,
  originalNames: initial.originalNames,
  text: notation,
  elements: elements.toReversed(),
  count: elements.length,
  pages: 1,
};

for (const [kind, original, replacement] of [
  ['value', 'width = 8', 'width = 19'],
  ['rename', 'part apple', 'part pear'],
  ['retype', 'Orchard::Tree', 'Orchard::Vine'],
]) {
  const change = await prepareStructure(
    before,
    seed.replace(original, replacement),
    localConverter,
  );
  assert.equal(change.kind, kind);
  await verifyReversal(before, change, localConverter);
  console.log(
    'PASS reversible ' +
      kind +
      ' on the same element with full graph restoration',
  );
}
