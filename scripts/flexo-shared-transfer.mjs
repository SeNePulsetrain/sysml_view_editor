import assert from 'node:assert/strict';
import { transferSession } from './flexo-transfer-session.mjs';

// A second client of this gateway may have already advanced the verified
// checkpoint. Such transfers can stage a draft but must never adopt an older
// checkpoint, invalidate a peer's approval or disturb the active session.
export function sharedTransfers(tickets, operations, current, external) {
  function reject(entry, ticket) {
    if (!entry.version || entry.local) return;
    const previous = entry.before;
    const { project, branch } = previous;
    function verify(next) {
      const active = current();
      assert.equal(tickets.get(ticket), entry);
      assert.equal(active.commit, next.commit);
      assert.equal(active.editable, next.editable);
      assert.equal(active.text, next.text);
    }
    const local = transferSession(
      project,
      branch,
      {
        async inspect(before, plan, commit) {
          assert.equal(current().commit, commit);
          const proposal = await operations.inspect(
            before,
            plan,
            commit,
            entry.version,
          );
          verify(proposal.next);
          return proposal;
        },
        async adopt(proposal) {
          verify(proposal.next);
          await operations.verifyCurrent(proposal);
          verify(proposal.next);
        },
      },
      () => tickets.delete(ticket),
    );
    local.block(previous, entry.plan, ticket);
    entry.local = local;
  }

  async function checkTransfer(body) {
    const entry = tickets.get(body?.ticket);
    if (!entry?.local) return external.checkTransfer(body);
    const preview = await entry.local.checkTransfer(body);
    entry.approval = preview.ticket;
    // The active gateway exposes checked editable source in its snapshot.
    // The browser verifies the comparison against those exact bytes.
    return { ...preview, notation: preview.text };
  }

  function acceptTransfer(body) {
    for (const entry of tickets.values()) {
      if (entry.approval && body?.ticket === entry.approval)
        return entry.local.acceptTransfer(body);
    }
    return external.acceptTransfer(body);
  }
  return { reject, checkTransfer, acceptTransfer };
}
