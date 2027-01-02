// The model ledger is separate from the library ledger. It contains model
// identifiers and edit values. Use only a private directory on a trusted host.
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { structureChange } from '../src/lib/workbench/entry/drawing-source.ts';
import { BranchBusyError, DrawingError } from './flexo-errors.mjs';
import { requireLab, stale, unknown } from './flexo-mcp-gateway.mjs';
import { propose } from './flexo-mcp-tools.mjs';

const invalid = 'Select a current proposal on the configured branch.';
const denied = 'This account cannot make that decision.';
const hash = (value) => createHash('sha256').update(value).digest('hex');

function setup(db, scope) {
  db.exec(
    'PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000;',
  );
  db.exec('BEGIN IMMEDIATE');
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version === 0) {
      requireLab(
        db.prepare('SELECT count(*) AS n FROM sqlite_master').get().n === 0,
        invalid,
      );
      db.exec(`
      CREATE TABLE scope(value TEXT NOT NULL) STRICT;
      CREATE TABLE requests(
        id TEXT PRIMARY KEY, actor TEXT NOT NULL, base TEXT NOT NULL, element TEXT NOT NULL,
        operation TEXT NOT NULL, proof TEXT NOT NULL, expires INTEGER NOT NULL,
        state TEXT NOT NULL, reviewer TEXT, decision TEXT, saved TEXT) STRICT;
      CREATE TABLE events(seq INTEGER PRIMARY KEY, time INTEGER NOT NULL,
        id TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL) STRICT;
      PRAGMA user_version=1;
      `);
      db.prepare('INSERT INTO scope VALUES(?)').run(scope);
    } else
      requireLab(
        version === 1 &&
          db.prepare('SELECT value FROM scope').get()?.value === scope,
        invalid,
      );
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function available(db) {
  requireLab(
    !db
      .prepare("SELECT 1 FROM requests WHERE state IN ('sending','unknown')")
      .get(),
    unknown,
  );
}
function ledger(db, now) {
  function event(id, actor, action, write) {
    db.exec('BEGIN IMMEDIATE');
    try {
      write();
      db.prepare(
        'INSERT INTO events(time,id,actor,action) VALUES (?,?,?,?)',
      ).run(now(), id, actor, action);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function load(id) {
    const row = db.prepare('SELECT * FROM requests WHERE id=?').get(id);
    requireLab(row, invalid);
    return row;
  }
  function insert(actor, op, element, proof) {
    const id = randomUUID();
    event(id, actor, 'proposed', () => {
      available(db);
      const n = db
        .prepare(
          "SELECT count(*) AS n FROM requests WHERE expires>? AND state IN ('proposed','approved')",
        )
        .get(now()).n;
      requireLab(n < 64, 'Too many active model proposals.');
      db.prepare(
        "INSERT INTO requests VALUES(?,?,?,?,?,?,?,'proposed',NULL,NULL,NULL)",
      ).run(
        id,
        actor,
        op.base,
        element,
        JSON.stringify(op),
        proof,
        now() + 8 * 3600000,
      );
    });
    return id;
  }
  function transition(row, actor, state, commit = null) {
    event(row.id, actor, state, () => {
      const approved = state === 'approved';
      const reviewer = approved ? actor : row.reviewer;
      const decision = approved ? randomUUID() : row.decision;
      const expires = approved
        ? Math.min(row.expires, now() + 300000)
        : row.expires;
      if (row.state !== 'sending') {
        available(db);
        requireLab(expires > now(), stale);
      }
      const result = db
        .prepare(
          'UPDATE requests SET state=?, reviewer=?, decision=?, expires=?, saved=? WHERE id=? AND state=? AND decision IS ?',
        )
        .run(
          state,
          reviewer,
          decision,
          expires,
          commit,
          row.id,
          row.state,
          row.decision,
        );
      requireLab(result.changes === 1, stale);
    });
    return load(row.id);
  }
  function history(before = Number.MAX_SAFE_INTEGER) {
    return db
      .prepare(
        "SELECT e.seq,e.time,e.id,e.actor,e.action,r.base,r.element,CASE WHEN e.action='saved' THEN r.saved END AS saved FROM events e JOIN requests r ON r.id=e.id WHERE e.seq<? ORDER BY e.seq DESC LIMIT 25",
      )
      .all(before);
  }
  return { load, insert, transition, history };
}

function details(row) {
  const { id, actor, base, element, reviewer, state, expires, saved } = row;
  return { id, author: actor, base, element, reviewer, state, expires, saved };
}
function bind(op, review) {
  const { project, branch, base, element, before, after } = review;
  return hash(
    JSON.stringify([project, branch, base, element, op, before, after]),
  );
}

async function checkedEdit(snapshot, drawing, op, signal, issue = false) {
  const { project, branch, commit, text: before } = await snapshot(signal);
  requireLab(op.base === commit, stale);
  const after = propose(before, op);
  const edit = structureChange(before, after);
  requireLab(edit && structureChange(after, before), invalid);
  const input = { project, branch, commit, text: after, reversal: 'required' };
  const result = await (issue ? drawing.review(input) : drawing.preview(input));
  requireLab(
    result.reversible === true &&
      Object.entries({ ...edit, project, branch, commit }).every(
        ([k, v]) => result[k] === v,
      ),
    invalid,
  );
  signal.throwIfAborted();
  const review = {
    project,
    branch,
    base: commit,
    element: result.element,
    before,
    after,
    edit,
  };
  return { review, proof: bind(op, review), ticket: result.ticket };
}

async function publish(book, row, drawing, ticket, review, snapshot) {
  const sending = book.transition(row, row.reviewer, 'sending');
  let receipt;
  try {
    receipt = await drawing.confirm({ ticket });
  } catch (error) {
    // A conflict during a later read cannot prove that the send failed.
    if (
      error instanceof BranchBusyError ||
      (error instanceof DrawingError && error.status === 412)
    ) {
      book.transition(sending, row.reviewer, 'refused');
      requireLab(false, stale);
    }
    book.transition(sending, row.reviewer, 'unknown');
    requireLab(false, unknown);
  }
  try {
    const { commit } = receipt;
    const signal = AbortSignal.timeout(120000);
    const head = await snapshot(signal);
    const [step] = (await drawing.history(signal, 1)).changes;
    requireLab(
      commit !== row.base &&
        head.commit === commit &&
        head.text === review.after &&
        step?.parent === row.base &&
        step.commit === commit &&
        step.element === row.element &&
        step.before === review.before &&
        step.after === review.after,
      unknown,
    );
    return details(book.transition(sending, row.reviewer, 'saved', commit));
  } catch {
    book.transition(sending, row.reviewer, 'unknown');
    requireLab(false, unknown);
  }
}

function reviewProof(row, actor) {
  return hash(JSON.stringify([row.id, row.actor, actor.name, row.proof]));
}
function decisions(book, drawing, snapshot, now) {
  return async function decide(actor, name, args, signal) {
    const row = book.load(args.id);
    requireLab(actor.role === 'reviewer' && actor.name !== row.actor, denied);
    requireLab(row.base === args.base && row.expires > now(), stale);
    const saving = name === 'publish_model_change';
    if (saving)
      requireLab(
        row.state === 'approved' &&
          row.reviewer === actor.name &&
          args.decision === row.decision,
        denied,
      );
    else
      requireLab(
        row.state === 'proposed' ||
          (name === 'decline_model_change' &&
            row.state === 'approved' &&
            row.reviewer === actor.name),
        stale,
      );
    if (name === 'decline_model_change')
      return details(book.transition(row, actor.name, 'declined'));
    const op = JSON.parse(row.operation);
    const { review, proof, ticket } = await checkedEdit(
      snapshot,
      drawing,
      op,
      signal,
      saving,
    );
    requireLab(row.proof === proof && row.element === review.element, stale);
    if (saving) return publish(book, row, drawing, ticket, review, snapshot);
    requireLab(
      name === 'approve_model_change' &&
        args.proof === reviewProof(row, actor) &&
        args.confirm === true,
      invalid,
    );
    const approved = book.transition(row, actor.name, 'approved');
    return { ...details(approved), decision: approved.decision };
  };
}

export function modelLedger({
  database,
  scope,
  drawing,
  snapshot,
  now = Date.now,
}) {
  const db = new DatabaseSync(database);
  try {
    setup(db, JSON.stringify([scope, drawing.project, drawing.branch]));
  } catch (error) {
    db.close();
    throw error;
  }
  const book = ledger(db, now);
  const decide = decisions(book, drawing, snapshot, now);
  async function call(actor, name, args, signal) {
    if (name === 'read_model') return snapshot(signal);
    if (name === 'model_events') return { events: book.history(args.before) };
    if (name === 'get_model_change') {
      const row = book.load(args.id);
      const info = details(row);
      if (!['proposed', 'approved'].includes(row.state) || row.expires <= now())
        return info;
      const op = JSON.parse(row.operation);
      const { review, proof } = await checkedEdit(
        snapshot,
        drawing,
        op,
        signal,
      );
      requireLab(
        row.proof === proof &&
          isDeepStrictEqual(details(book.load(args.id)), info),
        stale,
      );
      return {
        ...review,
        ...info,
        ...(actor.role === 'reviewer'
          ? { proof: reviewProof(row, actor) }
          : {}),
        ...(actor.role === 'reviewer' &&
        row.reviewer === actor.name &&
        row.state === 'approved'
          ? { decision: row.decision }
          : {}),
      };
    }
    available(db);
    if (name === 'propose_model_change') {
      requireLab(actor.role === 'author', denied);
      const { review, proof } = await checkedEdit(
        snapshot,
        drawing,
        args,
        signal,
      );
      const id = book.insert(actor.name, args, review.element, proof);
      return { ...review, ...details(book.load(id)) };
    }
    requireLab(args.confirm === true, invalid);
    return decide(actor, name, args, signal);
  }
  return { call, close: () => db.close() };
}
