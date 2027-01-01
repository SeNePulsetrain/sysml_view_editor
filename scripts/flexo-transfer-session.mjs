import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DrawingError } from './flexo-errors.mjs';

const invalid = () =>
  new DrawingError(
    409,
    'The transfer is no longer available. Refresh the comparison or reopen the branch.',
  );
function selection(body, project, branch, keys) {
  return (
    body?.project === project &&
    body.branch === branch &&
    Object.keys(body).length === keys.length + 2 &&
    keys.every(
      (key) =>
        Object.hasOwn(body, key) && typeof body[key] === 'string' && body[key],
    )
  );
}

// A rejected save ticket can only prepare a transfer. The new short-lived
// ticket authorizes a local checkpoint change and never a model write.
export function transferSession(project, branch, operations, activate) {
  let rejected;
  let pending;
  let working = false;
  function block(before, plan, ticket) {
    rejected = { before, plan, ticket };
    pending = undefined;
  }
  async function checkTransfer(body) {
    if (
      working ||
      !rejected ||
      !selection(body, project, branch, ['base', 'commit', 'ticket']) ||
      body.ticket !== rejected.ticket ||
      body.base !== rejected.before.commit ||
      body.commit === body.base
    )
      throw invalid();
    const { base, commit } = body;
    working = true;
    pending = undefined;
    try {
      const proposal = await operations.inspect(
        rejected.before,
        rejected.plan,
        commit,
      );
      const { next, transfer } = proposal;
      assert.ok(
        next.project === project &&
          next.branch === branch &&
          next.commit === commit,
      );
      const ticket = randomUUID();
      pending = { proposal, ticket, expires: Date.now() + 300000 };
      return {
        project,
        branch,
        base,
        commit,
        ticket,
        local: rejected.plan.text,
        notation: next.text,
        text: next.editable,
        ...(proposal.intermediate?.length
          ? { intermediate: proposal.intermediate }
          : {}),
        transfer: transfer ?? null,
      };
    } catch {
      throw new DrawingError(
        409,
        'Could not verify the newer model and its history. Keep your local copy and check the branch.',
      );
    } finally {
      working = false;
    }
  }
  async function acceptTransfer(body) {
    if (
      working ||
      !pending ||
      !selection(body, project, branch, ['ticket']) ||
      pending.ticket !== body.ticket ||
      pending.expires <= Date.now()
    )
      throw invalid();
    const { proposal, ticket } = pending;
    pending = undefined;
    working = true;
    try {
      await operations.adopt(proposal);
      activate(proposal.next);
      rejected = undefined;
      return { project, branch, ticket, commit: proposal.next.commit };
    } catch {
      throw invalid();
    } finally {
      working = false;
    }
  }
  return { block, checkTransfer, acceptTransfer };
}
