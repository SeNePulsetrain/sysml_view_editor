import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { DrawingError } from './flexo-errors.mjs';
import { pinReviews } from './flexo-pin-review.mjs';

const project = randomUUID(),
  branch = randomUUID(),
  base = randomUUID(),
  library = randomUUID(),
  from = randomUUID(),
  to = randomUUID(),
  usage = randomUUID(),
  commit = randomUUID();
const change = { project, branch, base, library, from, to };
function analysis(pin) {
  return {
    revisions: [
      { project, commit: base },
      { project: library, commit: pin },
    ],
    documents: 2,
    clean: true,
    diagnostics: 0,
    errors: 0,
    warnings: 0,
    references: 0,
  };
}

function report() {
  return {
    current: analysis(from),
    candidate: analysis(to),
    preview: {
      from: { project: library, commit: from },
      to: { project: library, commit: to },
      root: { base: { project, commit: base }, kind: 'simulation' },
      direct: [project],
      indirect: [],
      files: [
        {
          project: library,
          changed: ['generated.sysml'],
          added: [],
          removed: [],
        },
      ],
    },
  };
}
function lab() {
  const control = {
    time: 0,
    writes: 0,
    checks: 0,
    tag: '"tag"',
    usage,
    report: report(),
    save: () => ({ commit }),
  };
  const plan = {
    async inspect(ids) {
      assert.deepEqual(ids, Object.values(change));
      control.checks++;
      return control.report;
    },
    async prepare(ids) {
      assert.deepEqual(ids, Object.values(change));
      return {
        tag: control.tag,
        usage: control.usage,
        save: async () => {
          control.writes++;
          return control.save();
        },
      };
    },
  };
  const act = pinReviews({ project, branch }, plan, () => control.time);
  const review = (signal = new AbortController().signal) =>
    act('review', change, signal);
  const confirm = ({ ticket }, extra = {}) =>
    act(
      'confirm',
      { ...change, ticket, ...extra },
      new AbortController().signal,
    );
  const cancel = ({ ticket }, extra = {}) =>
    act(
      'cancel',
      { ...change, ticket, ...extra },
      new AbortController().signal,
    );
  return { review, confirm, control, plan, cancel };
}

test('review compares the exact pair twice and confirms one commit at most', async () => {
  const { review, confirm, control } = lab();
  const ticket = await review();
  assert.deepEqual(ticket.report, report());
  assert.equal(ticket.usage, usage);
  assert.equal(control.writes, 0);
  await assert.rejects(confirm(ticket, { to: randomUUID() }), { status: 409 });
  const competing = await review();
  const a = confirm(ticket);
  await assert.rejects(confirm(ticket), { status: 409 });
  assert.deepEqual(await a, { ...change, usage, commit });
  await assert.rejects(confirm(competing), { status: 409 });
  await assert.rejects(confirm(ticket), { status: 409 });
  assert.equal(control.checks, 3);
  assert.equal(control.writes, 1);
});

test('the review refuses diagnostics on either side and hidden changes to other dependencies', async () => {
  for (const side of ['current', 'candidate']) {
    const { review, control } = lab();
    Object.assign(control.report[side], {
      diagnostics: 1,
      clean: false,
      warnings: 1,
      references: 1,
    });
    await assert.rejects(review(), { status: 422 });
    assert.equal(control.writes, 0);
  }
  const { review, control } = lab();
  const extra = randomUUID();
  for (const side of ['current', 'candidate']) {
    control.report[side].documents++;
    control.report[side].revisions.push({
      project: extra,
      commit: randomUUID(),
    });
  }
  await assert.rejects(review(), { status: 422 });
  assert.equal(control.writes, 0);
});

test('a late change to a tag, usage or report invalidates the approval, even with identical visible names', async () => {
  for (const field of ['tag', 'usage', 'report', 'time']) {
    const { review, confirm, control } = lab();
    const ticket = await review();
    if (field === 'report') control.report.preview.files = [];
    else if (field === 'time') control.time = 300000;
    else control[field] = randomUUID();
    await assert.rejects(confirm(ticket), { status: 409 });
    assert.equal(control.writes, 0);
  }
});

test('a new review cannot slip through a concurrent confirmation', async () => {
  const { review, confirm, plan } = lab();
  const a = await review();
  const gate = Promise.withResolvers();
  const original = plan.inspect;
  const started = Promise.withResolvers();
  plan.inspect = () => {
    started.resolve();
    return gate.promise;
  };
  const waiting = review();
  await started.promise;
  plan.inspect = original;
  await confirm(a);
  gate.resolve(report());
  await assert.rejects(waiting, { status: 409 });
});

test('unknown outcome closes the writer, including after a lost reply or invalid receipt', async () => {
  for (const result of [null, { commit: base }, { commit: 'bad' }]) {
    const { review, confirm, control } = lab();
    const approval = await review();
    control.save = () => {
      if (result) return result;
      throw new Error('confidential');
    };
    await assert.rejects(
      confirm(approval),
      (error) =>
        error.status === 502 && !error.message.includes('confidential'),
    );
    await assert.rejects(review(), { status: 502 });
    await assert.rejects(confirm(approval), { status: 502 });
    assert.equal(control.writes, 1);
  }
});

test('a known rejection requires a fresh review but leaves the branch available', async () => {
  for (const status of [409, 412, 422]) {
    const { review, confirm, control } = lab();
    const approval = await review();
    control.save = () => {
      throw new DrawingError(status, 'confidential');
    };
    await assert.rejects(confirm(approval), {
      status: status === 422 ? 422 : 409,
    });
    await assert.rejects(confirm(approval), { status: 409 });
    control.save = () => ({ commit });
    await confirm(await review());
    assert.equal(control.writes, 2);
  }
});

test('review capacity is bounded and expires, cancellation and inspection failures cannot write', async () => {
  const { review, plan, control } = lab();
  for (let i = 0; i < 16; i++) await review();
  await assert.rejects(review(), { status: 429 });
  control.time = 300000;
  await review();
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(review(stop.signal), { name: 'AbortError' });
  plan.inspect = () => {
    throw new Error('confidential');
  };
  await assert.rejects(
    review(),
    (error) => error.status === 422 && !error.message.includes('confidential'),
  );
  assert.equal(control.writes, 0);
});

test('two blocked preparations cannot multiply expensive snapshot reads and stale heads fail before analysis', async () => {
  const { plan, control, review } = lab();
  const gate = Promise.withResolvers();
  const original = plan.prepare;
  plan.prepare = (...args) => gate.promise.then(() => original(...args));
  const first = review(),
    second = review();
  await assert.rejects(review(), { status: 429 });
  gate.resolve();
  await Promise.all([first, second]);
  plan.prepare = () => {
    throw new DrawingError(412, 'old branch');
  };
  await assert.rejects(review(), { status: 409 });
  assert.equal(control.checks, 2);
  assert.equal(control.writes, 0);
});

test('cancel revokes one exact ticket and releases capacity without contacting Flexo', async () => {
  const { review, confirm, cancel, control } = lab();
  const other = await review();
  for (let i = 0; i < 20; i++) {
    const current = await review();
    await assert.rejects(cancel(current, { to: randomUUID() }), {
      status: 409,
    });
    assert.deepEqual(await cancel(current), { cancelled: true });
    await assert.rejects(confirm(current), { status: 409 });
    await assert.rejects(cancel(current), { status: 409 });
  }
  assert.equal(control.writes, 0);
  assert.equal(control.checks, 21);
  await confirm(other);
  assert.equal(control.writes, 1);
});
