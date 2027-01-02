import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { launchModelTeam, reviewClient } from './serve-flexo-model-team.mjs';
export async function checkModelTeam(config, path) {
  const credentials = [];
  const accounts = ['author', 'reviewer'].map((role) => {
    const secret = randomBytes(32).toString('base64url');
    credentials.push(role + ':' + secret);
    return {
      role,
      name: role,
      digest: createHash('sha256').update(secret).digest('hex'),
    };
  });
  const root = await mkdtemp('sandbox/accounts-');
  await writeFile(root + '/users.json', JSON.stringify(accounts), {
    mode: 0o600,
  });
  async function launch(work) {
    const server = await launchModelTeam(config, path, root, 0);
    const [author, reviewer] = accounts.map(({ role }, i) => {
      const client = reviewClient(server.address().port, role, credentials[i]);
      return (name, args = {}) =>
        client.invoke(name, args, AbortSignal.timeout(200000));
    });
    try {
      return await work(author, reviewer);
    } finally {
      const stopped = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await stopped;
    }
  }
  try {
    const item = await launch(async (a, r) => {
      const { commit: base } = await a('read_model');
      const item = await a('propose_model_change', {
        base,
        owner: 'Greenhouse',
        kind: 'value',
        name: 'width',
        value: '10',
      });
      await assert.rejects(
        a('approve_model_change', {
          id: item.id,
          base,
          confirm: true,
          proof: '0'.repeat(64),
        }),
      );
      assert.equal((await r('read_model')).commit, base);
      console.log(
        'PASS author created proposal, author cannot approve, branch unchanged',
      );
      return item;
    });
    const { id, base } = item;
    const grant = await launch(async (a, r) => {
      const details = await r('get_model_change', { id });
      assert.equal(details.after, item.after);
      assert.equal(details.author, 'author');
      const grant = await r('approve_model_change', {
        id,
        base,
        proof: details.proof,
        confirm: true,
      });
      assert.equal((await r('read_model')).commit, base);
      console.log('PASS approved exact delta after restart with no write');
      return grant;
    });
    const saved = await launch(async (a, r) => {
      const details = await r('get_model_change', { id });
      assert.equal(details.decision, grant.decision);
      assert.ok(!(await a('get_model_change', { id })).decision);
      const action = { id, base, decision: details.decision, confirm: true };
      const saved = await r('publish_model_change', action);
      assert.equal(saved.state, 'saved');
      await assert.rejects(r('publish_model_change', action));
      const result = await a('read_model');
      assert.equal(result.commit, saved.saved);
      assert.equal(result.text, item.after);
      console.log(
        'PASS recovered approval after second restart, verified successor, replay rejected',
      );
      return saved;
    });
    await launch(async (a) => {
      const history = await a('model_events');
      assert.deepEqual(
        history.events.map((e) => e.action),
        ['saved', 'sending', 'approved', 'proposed'],
      );
      assert.equal((await a('read_model')).commit, saved.saved);
      console.log('PASS audit and model persisted across third restart');
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
