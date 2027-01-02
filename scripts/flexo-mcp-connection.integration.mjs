// Requires the pinned Toolkit and its prepared library, no Flexo service.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { previewConnection } from './flexo-mcp-connection.mjs';

const text = `package Wiring {
    part def Canvas {
        part left : Dot;
        part right : Dot;
        attribute width = 8;
    }
    part def Dot {
        part left : Pin;
        part right : Pin;
    }
    part def Pin;
}
`;
const head = {
  project: randomUUID(),
  branch: randomUUID(),
  commit: randomUUID(),
  text,
};
const request = {
  base: head.commit,
  owner: 'Dot',
  name: 'wire',
  from: 'left',
  to: 'right',
};
const candidate = text.replace(
  'part right : Pin;',
  'part right : Pin;\n        connection wire connect left to right;',
);

test('resolve a connection in the chosen definition with names repeated in another owner', async () => {
  const client = { read: async () => head };
  const result = await previewConnection(
    client,
    head,
    request,
    AbortSignal.timeout(60000),
  );
  assert.deepEqual(result, {
    ...request,
    project: head.project,
    branch: head.branch,
    before: text,
    after: candidate,
    previewOnly: true,
  });
});

test('reject a moving head and a reserved name detected by the engine', async () => {
  const client = { read: async () => ({ ...head, commit: randomUUID() }) };
  const signal = AbortSignal.timeout(60000);
  await assert.rejects(
    previewConnection(client, head, request, signal),
    /branch/i,
  );
  await assert.rejects(
    previewConnection(client, head, { ...request, name: 'part' }, signal),
    /verify/i,
  );
});
