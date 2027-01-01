import { randomUUID } from 'node:crypto';
import { DrawingError } from './flexo-errors.mjs';

const invalid = () =>
  new DrawingError(
    409,
    'The checkpoint needs a fresh review. Reopen the picker or restart the launcher.',
  );

// The latest projection was verified during startup. Reading it in the
// picker must neither replace the private checkpoint nor grant write access.
export function withCheckpointReview(session, previous, adopt) {
  const { project, branch } = session;
  let waiting = true;
  let working = false;
  let pending;

  function checkpointReview(snapshot) {
    if (!waiting) return;
    if (working) throw invalid();
    pending = undefined;
    const text = session.editableSource(snapshot);
    if (text === undefined) throw invalid();
    const ticket = randomUUID();
    pending = { ticket, commit: snapshot.commit, expires: Date.now() + 300000 };
    return { ticket, previous, text };
  }
  async function acceptTransfer(body) {
    if (!waiting) return session.acceptTransfer(body);
    if (
      working ||
      !pending ||
      pending.expires <= Date.now() ||
      body?.project !== project ||
      body.branch !== branch ||
      body.ticket !== pending.ticket ||
      Object.keys(body).length !== 3
    )
      throw invalid();
    const { ticket, commit } = pending;
    pending = undefined;
    working = true;
    try {
      await adopt();
      waiting = false;
      return { project, branch, commit, ticket };
    } catch {
      throw invalid();
    } finally {
      working = false;
    }
  }
  return {
    ...session,
    checkpointReview,
    editableSource: (s) => (waiting ? undefined : session.editableSource(s)),
    async review(body) {
      if (waiting) throw invalid();
      return session.review(body);
    },
    acceptTransfer,
  };
}
