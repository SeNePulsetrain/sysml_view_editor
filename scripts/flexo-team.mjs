// One private SQLite file per endpoint, project and branch. All decisions
// happen synchronously in short transactions, outside network operations.
import { DatabaseSync } from 'node:sqlite';
import { createHash, timingSafeEqual, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import Type from 'typebox';
import { Compile } from 'typebox/compile';
import { checkImpact } from '../src/lib/workspace/project/proposal-impact.ts';
import { DrawingError } from './flexo-errors.mjs';

const exact = { additionalProperties: false };
const id = Type.String({
  pattern: '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$',
  maxLength: 36,
});
const label = Type.String({ pattern: '^[a-z][a-z0-9_-]{0,47}$' });
const sha = Type.String({ pattern: '^[a-f0-9]{64}$' });
const roles = Type.Union([Type.Literal('author'), Type.Literal('reviewer')]);
const accounts = Compile(
  Type.Array(Type.Object({ name: label, role: roles, digest: sha }, exact), {
    minItems: 2,
    maxItems: 128,
  }),
);
const request = Type.Array(id, { minItems: 6, maxItems: 6 });
const proposal = Compile(
  Type.Object(
    {
      ids: request,
      author: label,
      usage: id,
      expires: Type.Integer(),
      impact: Type.Unknown(),
    },
    exact,
  ),
);
const uuid = Compile(id);
const digest = (value) => createHash('sha256').update(value).digest('hex');
const denied = () =>
  new DrawingError(403, 'This account cannot perform this action.');
const stale = () =>
  new DrawingError(
    409,
    'Use a current proposal and review it with the same account.',
  );
const uncertain = () =>
  new DrawingError(
    502,
    'No verified receipt. Inspect branch history before acting.',
  );
function check(value) {
  if (!value) throw new Error('Invalid team configuration or database.');
}
export function authenticate(users) {
  check(accounts.Check(users));
  for (const key of ['name', 'digest'])
    check(new Set(users.map((u) => u[key])).size === users.length);
  check(new Set(users.map((u) => u.role)).size === 2);
  const known = new Map(
    users.map(({ name, role, digest }) => [
      name,
      { role, hash: Buffer.from(digest, 'hex') },
    ]),
  );
  return (header) => {
    if (
      typeof header !== 'string' ||
      !/^Basic [a-zA-Z0-9+/]{58,124}={0,2}$/i.test(header)
    )
      return;
    const value = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const parts = /^([a-z][a-z0-9_-]{0,47}):([A-Za-z0-9_-]{43})$/.exec(value);
    if (!parts) return;
    const account = known.get(parts[1]);
    if (
      !account ||
      !timingSafeEqual(account.hash, Buffer.from(digest(parts[2]), 'hex'))
    )
      return;
    return { name: parts[1], role: account.role };
  };
}

function atomic(db, task) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = task();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function setup(db, scope) {
  db.exec(
    'PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000;',
  );
  atomic(db, () => {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version === 0) {
      check(
        db.prepare('SELECT count(*) AS n FROM sqlite_master').get().n === 0,
      );
      db.exec(`
        CREATE TABLE settings(scope TEXT NOT NULL) STRICT;
        CREATE TABLE inbox(id TEXT PRIMARY KEY, entry TEXT NOT NULL) STRICT;
        CREATE TABLE reviews(key TEXT PRIMARY KEY, actor TEXT NOT NULL, proposal TEXT NOT NULL, ids TEXT NOT NULL, proof TEXT NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL, saved TEXT) STRICT;
        CREATE TABLE events(seq INTEGER PRIMARY KEY, time INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, proposal TEXT NOT NULL, ids TEXT NOT NULL, related TEXT) STRICT;
        PRAGMA user_version=1;
      `);
      db.prepare('INSERT INTO settings VALUES (?)').run(scope);
    } else
      check(
        version === 1 &&
          db.prepare('SELECT scope FROM settings').get()?.scope === scope,
      );
  });
}

// Persist only a digest of a ticket and of the exact review. Source text,
// credentials and the names of affected parts never enter the database.
function proof({ usage, tag, report, details }) {
  return digest(
    JSON.stringify({ usage, tag, report, details }, (_key, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]]),
          )
        : value,
    ),
  );
}

export function openTeam(
  { database, users, endpoint, project, branch },
  clock = Date.now,
) {
  const login = authenticate(users);
  check(
    typeof database === 'string' &&
      database.length > 0 &&
      uuid.Check(project) &&
      uuid.Check(branch),
  );
  const db = new DatabaseSync(database);
  try {
    setup(db, JSON.stringify([new URL(endpoint).origin, project, branch]));
  } catch (error) {
    db.close();
    throw error;
  }
  function log(actor, action, proposal, ids, related = null) {
    db.prepare(
      'INSERT INTO events(time,actor,action,proposal,ids,related) VALUES (?,?,?,?,?,?)',
    ).run(clock(), actor, action, proposal, JSON.stringify(ids), related);
  }
  function entries() {
    const items = new Map();
    for (const { id, entry } of db
      .prepare('SELECT * FROM inbox ORDER BY rowid LIMIT 65')
      .all()) {
      const item = JSON.parse(entry);
      check(
        uuid.Check(id) &&
          proposal.Check(item) &&
          item.ids[0] === project &&
          item.ids[1] === branch &&
          items.size < 64,
      );
      checkImpact(item.impact);
      if (item.expires > clock()) items.set(id, item);
    }
    return items;
  }
  function record(actor, previous, task) {
    if (actor?.role !== 'author') throw denied();
    return atomic(db, () => {
      const active = entries();
      if (previous && active.get(previous)?.author !== actor.name)
        throw denied();
      const before = new Set(active.keys());
      const key = task(active);
      const item = active.get(key);
      if (!before.has(key)) {
        item.author = actor.name;
        check(proposal.Check(item));
        db.exec('DELETE FROM inbox');
        const insert = db.prepare('INSERT INTO inbox VALUES (?,?)');
        for (const [id, value] of active) insert.run(id, JSON.stringify(value));
        log(
          actor.name,
          previous ? 'rebased' : 'proposed',
          key,
          item.ids,
          previous ?? null,
        );
      }
      return key;
    });
  }

  return {
    login,
    entries,
    record,
    ...approvals(db, clock, entries, log),
    recover: recovery(db, clock, log, project, branch),
    clock,
    close: () => db.close(),
  };
}

function approvals(db, clock, entries, log) {
  function available() {
    if (
      db
        .prepare("SELECT 1 FROM reviews WHERE state IN ('sending','unknown')")
        .get()
    )
      throw uncertain();
  }
  function reviewer(actor) {
    if (actor?.role !== 'reviewer') throw denied();
    return actor.name;
  }
  function issue(actor, ticket, ids, result) {
    const who = reviewer(actor);
    return atomic(db, () => {
      available();
      const match = [...entries()].find(([, e]) =>
        isDeepStrictEqual(e.ids, ids),
      );
      if (!match) throw stale();
      const [id, item] = match;
      if (
        item.author === who ||
        item.usage !== result.usage ||
        !isDeepStrictEqual(item.impact, result.details.summary)
      )
        throw stale();
      db.prepare(
        "DELETE FROM reviews WHERE state NOT IN ('sending','unknown') AND expires<=?",
      ).run(clock());
      if (
        db
          .prepare("SELECT count(*) AS n FROM reviews WHERE state='issued'")
          .get().n >= 16
      )
        throw new DrawingError(429, 'Too many pending reviews.');
      db.prepare("INSERT INTO reviews VALUES(?,?,?,?,?,?,'issued',NULL)").run(
        digest(ticket),
        who,
        id,
        JSON.stringify(ids),
        JSON.stringify({ usage: result.usage, hash: proof(result) }),
        Math.min(item.expires, clock() + 300000),
      );
      log(who, 'reviewed', id, ids);
      return { author: item.author, proposal: id };
    });
  }
  function lookup(actor, ticket, ids) {
    const who = reviewer(actor);
    const row = db
      .prepare('SELECT * FROM reviews WHERE key=? AND actor=? AND ids=?')
      .get(digest(ticket), who, JSON.stringify(ids));
    if (!row || row.expires <= clock()) throw stale();
    return row;
  }
  function redeem(actor, ticket, ids, cancel) {
    return atomic(db, () => {
      available();
      const row = lookup(actor, ticket, ids);
      if (row.state !== 'issued') throw stale();
      if (cancel) {
        db.prepare('DELETE FROM reviews WHERE key=?').run(row.key);
        log(row.actor, 'cancelled', row.proposal, ids);
        return;
      }
      db.prepare("UPDATE reviews SET state='checking' WHERE key=?").run(
        row.key,
      );
      db.exec("DELETE FROM reviews WHERE state='issued'");
      log(row.actor, 'requested', row.proposal, ids);
      return row;
    });
  }

  function begin(row, result) {
    return atomic(db, () => {
      available();
      const ids = JSON.parse(row.ids);
      const item = entries().get(row.proposal);
      if (
        !item ||
        !isDeepStrictEqual(item.ids, ids) ||
        item.author === row.actor ||
        proof(result) !== JSON.parse(row.proof).hash
      )
        throw stale();
      const marker = randomUUID();
      const sealed = JSON.stringify({
        ...JSON.parse(row.proof),
        marker,
        tag: result.tag,
      });
      const update = db
        .prepare(
          "UPDATE reviews SET state='sending',proof=? WHERE key=? AND state='checking' AND expires>?",
        )
        .run(sealed, row.key, clock());
      if (!update.changes) throw stale();
      log(row.actor, 'approved', row.proposal, ids);
      return marker;
    });
  }

  function finish(row, state, commit = null) {
    atomic(db, () => {
      check(['rejected', 'unknown', 'saved'].includes(state));
      check(state === 'saved' ? uuid.Check(commit) : commit === null);
      const update = db
        .prepare(
          "UPDATE reviews SET state=?,saved=?,expires=? WHERE key=? AND state='sending'",
        )
        .run(state, commit, clock() + 300000, row.key);
      check(update.changes === 1);
      log(row.actor, state, row.proposal, JSON.parse(row.ids), commit);
    });
  }
  function status(actor, ticket, ids) {
    const row = lookup(actor, ticket, ids);
    if (row.state !== 'saved' || !uuid.Check(row.saved)) throw uncertain();
    const [project, branch, base, library, from, to] = ids;
    const binding = JSON.parse(row.proof);
    check(uuid.Check(binding.usage));
    return {
      project,
      branch,
      base,
      library,
      from,
      to,
      usage: binding.usage,
      commit: row.saved,
    };
  }
  function history(actor, cursor = 0, recent = false) {
    reviewer(actor);
    check(Number.isSafeInteger(cursor) && cursor >= 0);
    return db
      .prepare(
        recent
          ? 'SELECT * FROM events WHERE seq<? ORDER BY seq DESC LIMIT 25'
          : 'SELECT * FROM events WHERE seq>? ORDER BY seq LIMIT 100',
      )
      .all(recent && !cursor ? Number.MAX_SAFE_INTEGER : cursor)
      .map(({ ids, ...event }) => {
        const [project, branch, base, library, from, to] = JSON.parse(ids);
        return { ...event, project, branch, base, library, from, to };
      });
  }
  return { issue, redeem, begin, finish, status, history };
}

function recovery(db, clock, log, project, branch) {
  return async (verify) => {
    const row = db
      .prepare("SELECT * FROM reviews WHERE state IN ('sending','unknown')")
      .get();
    if (!row) return true;
    const ids = JSON.parse(row.ids);
    const binding = JSON.parse(row.proof);
    check(ids[0] === project && ids[1] === branch);
    let result;
    try {
      result = await verify(ids, binding);
    } catch {
      return false;
    }
    if (!uuid.Check(result?.commit) || result.commit === ids[2]) return false;
    return atomic(db, () => {
      const saved = db
        .prepare(
          "UPDATE reviews SET state='saved',saved=?,expires=? WHERE key=? AND proof=? AND state IN ('sending','unknown')",
        )
        .run(result.commit, clock() + 300000, row.key, row.proof);
      if (!saved.changes) return false;
      log(row.actor, 'saved', row.proposal, ids, result.commit);
      return true;
    });
  };
}
