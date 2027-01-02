// Run only with newly created synthetic projects. No user account file is used.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, approve } from './check-flexo-proposals.mjs';
import { launchTeam } from './serve-flexo-team.mjs';
import { readCommitInfo } from './flexo-reader.mjs';

function account(name, role) {
  const password = randomBytes(32).toString('base64url');
  const digest = createHash('sha256').update(password).digest('hex');
  return {
    user: { name, role, digest },
    password,
    account: name + ':' + password,
  };
}
async function usingGateway(config, dir, work) {
  const server = await launchTeam(config, dir);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  try {
    return await work('http://127.0.0.1:' + port, port);
  } finally {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
}

// Preserve the exact durable state after approval and before the reply.
// A second launcher can then reproduce a restart without another write.
async function snapshotSend(dir, project, work) {
  const snapshot = await mkdtemp(join(dir, 'interrupted-'));
  await copyFile(join(dir, 'users.json'), join(snapshot, 'users.json'));
  const requests = channel('undici:request:create');
  let posts = 0,
    error;
  function observe({ request }) {
    if (
      request.method !== 'POST' ||
      !request.path.startsWith('/projects/' + project + '/commits?')
    )
      return;
    if (++posts !== 1) return;
    try {
      const db = new DatabaseSync(join(dir, 'reviews.sqlite'), {
        readOnly: true,
      });
      try {
        assert.equal(
          db
            .prepare("SELECT count(*) AS n FROM reviews WHERE state='sending'")
            .get().n,
          1,
        );
        db.prepare('VACUUM INTO ?').run(join(snapshot, 'reviews.sqlite'));
      } finally {
        db.close();
      }
    } catch (failure) {
      error = failure;
    }
  }
  requests.subscribe(observe);
  try {
    await work(snapshot);
    if (error) throw error;
    assert.equal(posts, 1);
  } finally {
    requests.unsubscribe(observe);
  }
}

export async function checkTeam(
  config,
  consumer,
  library,
  { base, from, usage },
) {
  const { project, branch } = consumer;
  const pinTarget = { project, branch };
  const settings = { ...config, pinTarget, projectUsage: true };
  const to = await library.commit(
    'package Shapes { part def Mark; part def Triangle; }',
    true,
  );
  const change = { base, library: library.project, from, to };
  const alice = account('alice', 'author'),
    bob = account('bob', 'reviewer');
  const dir = await mkdtemp(join(tmpdir(), 'team-check-'));
  try {
    await writeFile(
      join(dir, 'users.json'),
      JSON.stringify([alice.user, bob.user]),
      { mode: 0o600 },
    );
    const { id } = await usingGateway(settings, dir, async (origin, port) => {
      const client = connect(pinTarget, port, alice.account);
      try {
        const proposal = await client.call('propose_library_change', change);
        await consumer.guard(base);
        const headers = {
          Authorization:
            'Basic ' + Buffer.from(alice.account).toString('base64'),
          Origin: origin,
          'X-Flexo-Client': 'editor',
          'Content-Type': 'application/json',
        };
        const refused = await fetch(origin + '/flexo-api/library/review', {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...pinTarget, ...change }),
        });
        assert.equal(refused.status, 403);
        console.log(
          'PASS authenticated author proposed via MCP and could not approve',
        );
        return proposal;
      } finally {
        client.close();
      }
    });
    await snapshotSend(dir, project, async (snapshot) => {
      const commit = await usingGateway(settings, dir, (origin) =>
        approve(origin, { ...pinTarget, ...change, usage }, consumer, {
          id,
          undo: false,
          httpCredentials: {
            origin,
            username: bob.user.name,
            password: bob.password,
          },
          author: alice.user.name,
          single: true,
        }),
      );
      await consumer.guard(commit);
      assert.equal(
        (await readCommitInfo(config, project, commit)).previousCommit?.['@id'],
        base,
      );
      console.log(
        'PASS reviewer saw the author and approved the exact proposal after a gateway restart',
      );
      for (const store of [dir, snapshot])
        await usingGateway(settings, store, async (origin) => {
          const headers = {
            Authorization:
              'Basic ' + Buffer.from(bob.account).toString('base64'),
            'X-Flexo-Client': 'editor',
          };
          const reply = await fetch(origin + '/flexo-api/library/audit', {
            headers,
          });
          assert.equal(reply.status, 200);
          const events = await reply.json();
          assert.deepEqual(
            events.map((row) => [row.actor, row.action]),
            [
              ['alice', 'proposed'],
              ['bob', 'reviewed'],
              ['bob', 'requested'],
              ['bob', 'approved'],
              ['bob', 'saved'],
            ],
          );
          assert.ok(
            events.every(
              (e) =>
                e.proposal === id &&
                e.base === base &&
                e.library === library.project,
            ),
          );
          assert.equal(events.at(-1).related, commit);
        });
      await consumer.guard(commit);
    });
    console.log(
      'PASS the durable history matches author, reviewer, proposal and verified Flexo commit after an interrupted send, with exactly one POST',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
