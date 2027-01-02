import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import Type from 'typebox';
import { Compile } from 'typebox/compile';
import { readUsageReport } from '../src/lib/workspace/project/usage-report.ts';
import { checkImpactDetails } from '../src/lib/workspace/project/proposal-impact.ts';
import { validPinEndpoint } from './flexo-pin-commit.mjs';
import { DrawingError } from './flexo-errors.mjs';

const id = Type.String({
  pattern: '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$',
  maxLength: 36,
});
const uuid = Compile(id);
const scope = { project: id, branch: id };
const change = { ...scope, base: id, library: id, from: id, to: id };
const shape = (fields) =>
  Compile(Type.Object(fields, { additionalProperties: false }));
const target = shape(scope);
const review = shape(change);
const confirm = shape({ ...change, ticket: id });

export function validatePinTarget({ projectUsage, pinTarget, endpoint }) {
  if (pinTarget === undefined) return;
  if (
    projectUsage !== true ||
    !target.Check(pinTarget) ||
    !validPinEndpoint(endpoint)
  )
    throw new Error(
      'Library updates require a loopback API with an explicit port, library resolution and one project and branch.',
    );
  return Object.freeze({ ...pinTarget });
}

const stale = () =>
  new DrawingError(
    409,
    'This review is no longer current. Reload the branch and review again.',
  );
const declined = () =>
  new DrawingError(
    422,
    'Cannot verify a clean single-library update. Check access, revisions and server support.',
  );
const uncertain = () =>
  new DrawingError(
    502,
    'The library update could not be verified. Inspect branch history before restarting the gateway. Do not retry.',
  );

function requestIds(action, body, scope) {
  const schema = action === 'review' ? review : confirm;
  if (
    !schema.Check(body) ||
    body.from === body.to ||
    body.project === body.library
  )
    throw new DrawingError(400, 'Invalid library update.');
  const { project, branch, base, library, from, to } = body;
  if (project !== scope.project || branch !== scope.branch)
    throw new DrawingError(403, 'Outside the configured project or branch.');
  return [project, branch, base, library, from, to];
}

export function cleanLibraryReport(data, ids) {
  const report = readUsageReport(data, ids);
  if (!report.current.clean || !report.candidate.clean) throw declined();
  // Require separate review of changes to the transitive dependency set.
  const others = (side) =>
    side.revisions.filter((item) => item.project !== ids[3]);
  if (!isDeepStrictEqual(others(report.current), others(report.candidate)))
    throw declined();
  return report;
}

async function verified(plan, ids, signal) {
  try {
    const prepared = await plan.prepare(ids, signal);
    const result = await plan.inspect(ids, signal);
    const report = cleanLibraryReport(result.report, ids);
    const details = checkImpactDetails(result.details);
    signal.throwIfAborted();
    if (
      !uuid.Check(prepared.usage) ||
      typeof prepared.tag !== 'string' ||
      !prepared.tag
    )
      throw declined();
    return { report, details, ...prepared };
  } catch (error) {
    if (error instanceof DrawingError && [409, 412].includes(error.status))
      throw stale();
    throw declined();
  }
}

// Tickets are process-local. Only the exact reviewed request may consume
// one, and any attempt to write retires all competing reviews on this branch.
export function pinReviews(scope, plan, now = () => performance.now()) {
  const { team } = plan;
  const tickets = new Map();
  // A browser may lose a successful reply. Status has no path to save().
  // Keep only identifiers, never the source or the review contents.
  const receipts = new Map();
  let pending;
  let busy = false;
  let blocked = false;
  let generation = 0;
  let checking = 0;

  async function propose(ids, signal, actor) {
    const initial = generation;
    const { usage, tag, report, details } = await verified(plan, ids, signal);
    if (blocked || busy || initial !== generation) throw stale();
    const ticket = randomUUID();
    if (team) {
      const identity = team.issue(actor, ticket, ids, {
        usage,
        tag,
        report,
        details,
      });
      return { ticket, usage, report, details, identity };
    }
    const time = now();
    for (const [key, item] of tickets)
      if (item.expires <= time) tickets.delete(key);
    if (tickets.size >= 16)
      throw new DrawingError(
        429,
        'Too many pending library reviews. Wait for older reviews to expire.',
      );
    tickets.set(ticket, {
      ids,
      usage,
      tag,
      report: structuredClone(report),
      details: structuredClone(details),
      expires: time + 300_000,
    });
    return { ticket, usage, report, details };
  }

  function redeem(ticket, ids) {
    const previous = tickets.get(ticket);
    if (
      !previous ||
      !isDeepStrictEqual(previous.ids, ids) ||
      previous.expires <= now()
    )
      throw stale();
    tickets.delete(ticket);
    return previous;
  }
  function prune() {
    for (const [key, value] of receipts)
      if (value.expires <= now()) receipts.delete(key);
  }

  async function status(ticket, ids, actor) {
    if (pending?.ticket === ticket && isDeepStrictEqual(pending.ids, ids)) {
      if (pending.waiting) throw uncertain();
      pending.waiting = true;
      await pending.done.promise;
    }
    if (team) return team.status(actor, ticket, ids);
    prune();
    const previous = receipts.get(ticket);
    if (!previous || !isDeepStrictEqual(previous.ids, ids)) throw uncertain();
    return { ...previous.receipt };
  }

  async function apply({ ticket, ...change }, ids, signal, actor) {
    const previous = team
      ? team.redeem(actor, ticket, ids, false)
      : redeem(ticket, ids);
    tickets.clear();
    generation++;
    busy = true;
    pending = { ticket, ids, done: Promise.withResolvers() };
    try {
      const { usage, tag, report, details, save } = await verified(
        plan,
        ids,
        signal,
      );
      if (
        !team &&
        (previous.usage !== usage ||
          previous.tag !== tag ||
          !isDeepStrictEqual(previous.report, report) ||
          !isDeepStrictEqual(previous.details, details))
      )
        throw stale();
      signal.throwIfAborted();
      const marker = team?.begin(previous, { usage, tag, report, details });
      try {
        const { commit } = await save(marker);
        if (!uuid.Check(commit) || commit === change.base) throw uncertain();
        const receipt = { ...change, usage, commit };
        if (team) {
          team.finish(previous, 'saved', commit);
          return receipt;
        }
        prune();
        if (receipts.size >= 16) receipts.delete(receipts.keys().next().value);
        receipts.set(ticket, { ids, receipt, expires: now() + 300_000 });
        return { ...receipt };
      } catch (error) {
        if (error instanceof DrawingError) {
          if ([409, 412, 422].includes(error.status))
            team?.finish(previous, 'rejected');
          if ([409, 412].includes(error.status)) throw stale();
          if (error.status === 422) throw declined();
        }
        // Fail closed after a missing or contradictory receipt. No new ticket
        // or subsequent POST in this process can race an unconfirmed commit.
        blocked = true;
        team?.finish(previous, 'unknown');
        throw uncertain();
      }
    } finally {
      pending.done.resolve();
      pending = undefined;
      busy = false;
    }
  }

  return async (action, body, client, actor) => {
    const ids = requestIds(action, body, scope);
    if (action === 'status') return status(body.ticket, ids, actor);
    if (blocked) throw uncertain();
    if (busy) throw stale();
    const signal = AbortSignal.any([client, AbortSignal.timeout(165_000)]);
    signal.throwIfAborted();
    if (action === 'review') {
      if (checking >= 2)
        throw new DrawingError(
          429,
          'Library checks are busy. Try again shortly.',
        );
      checking++;
      try {
        return await propose(ids, signal, actor);
      } finally {
        checking--;
      }
    }
    if (action === 'cancel') {
      if (team) team.redeem(actor, body.ticket, ids, true);
      else redeem(body.ticket, ids);
      return { cancelled: true };
    }
    if (action === 'confirm') return apply(body, ids, signal, actor);
    throw new DrawingError(400, 'Invalid library action.');
  };
}
