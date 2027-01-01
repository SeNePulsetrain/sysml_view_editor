import { afterEach, expect, test, vi } from 'vitest';
import { acceptTransfer, checkTransfer } from './flexo-transfer-client';
import type { FlexoSnapshot } from './flexo-client';

const id = (n: number) =>
  '22222222-2222-4222-8222-' + String(n).padStart(12, '0');
const text =
  'package Orchard {\n    part def Plot {\n        attribute width = 8;\n    }\n}\n';
const base: FlexoSnapshot = {
  project: id(1),
  branch: id(2),
  commit: id(3),
  projectName: 'Plant',
  branchName: 'main',
  text,
  pages: 1,
  count: 11,
  canRename: true,
  canAppend: true,
  canRetype: true,
  canExtend: true,
  canResolve: true,
};
const current = { ...base, commit: id(4), text: text.replace('8', '11') };
const local = text.replace('8', '13');
const rejected = { ticket: id(5), text: local };
const response = {
  project: base.project,
  branch: base.branch,
  base: base.commit,
  commit: current.commit,
  ticket: id(6),
  notation: current.text,
  text: current.text,
  local,
  transfer: { kind: 'conflict', text: local },
};
const signal = new AbortController().signal;
afterEach(() => vi.unstubAllGlobals());

test('only sends the selected revisions and tickets to the local gateway', async () => {
  const { project, branch, commit, ticket } = response;
  const mock = vi
    .fn()
    .mockResolvedValueOnce(Response.json(response))
    .mockResolvedValueOnce(Response.json({ ticket, project, branch, commit }));
  vi.stubGlobal('fetch', mock);
  const preview = await checkTransfer(base, current, rejected, signal);
  expect(preview.snapshot.commit).toBe(commit);
  expect(preview.transfer).toEqual({ kind: 'conflict', text: local });
  await acceptTransfer(preview, signal);
  expect(
    mock.mock.calls.map(([url, options]) => [url, JSON.parse(options.body)]),
  ).toEqual([
    [
      '/flexo-api/transfer/check',
      { project, branch, base: base.commit, commit, ticket: rejected.ticket },
    ],
    ['/flexo-api/transfer/accept', { project, branch, ticket }],
  ]);
  for (const [, options] of mock.mock.calls) {
    expect(options).toMatchObject({
      method: 'POST',
      mode: 'same-origin',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
    });
  }
});

test('rejects source substitution, wrong identity, malformed data and false conflict labels', async () => {
  for (const patch of [
    { project: id(12) },
    { base: id(12) },
    { commit: id(12) },
    { branch: id(12) },
    { ticket: rejected.ticket },
    { local: 'private' },
    { text: 'bad' },
    { notation: 'private' },
    { extra: 'private' },
    { transfer: null },
    { transfer: { kind: 'independent', text: local } },
    { transfer: { kind: 'conflict', text: text.replace('8', '15') } },
  ]) {
    vi.stubGlobal('fetch', async () =>
      Response.json({ ...response, ...patch }),
    );
    await expect(
      checkTransfer(base, current, rejected, signal),
    ).rejects.toThrow(/^Could not verify the transfer/);
  }
});

test('refuses another branch or the same head without contacting the gateway', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const invalid of [
    { ...current, branch: id(12) },
    base,
    { ...current, project: id(12) },
  ])
    await expect(
      checkTransfer(base, invalid, rejected, signal),
    ).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});
test('a stale or mismatched acceptance never signals success or retries', async () => {
  vi.stubGlobal('fetch', async () => Response.json(response));
  const preview = await checkTransfer(base, current, rejected, signal);
  for (const reply of [
    new Response(null, { status: 409 }),
    Response.json({
      ticket: id(10),
      project: base.project,
      branch: base.branch,
      commit: current.commit,
    }),
    Response.json({ error: 'private' }),
  ]) {
    const call = vi.fn(async () => reply);
    vi.stubGlobal('fetch', call);
    await expect(acceptTransfer(preview, signal)).rejects.toThrow(
      /^Could not confirm/,
    );
    expect(call).toHaveBeenCalledTimes(1);
  }
});

test('validates every intermediate source and counts only distinct commits', async () => {
  const step = { commit: id(27), text: text.replace('8', '10') };
  const mock = (intermediate: unknown) =>
    vi.stubGlobal('fetch', async () =>
      Response.json({ ...response, intermediate }),
    );
  mock([step]);
  const checked = await checkTransfer(base, current, rejected, signal);
  expect(checked.steps).toBe(2);
  expect(checked.transfer).toEqual({ kind: 'conflict', text: local });
  for (const intermediate of [
    [],
    [step, step],
    [{ ...step, commit: base.commit }],
    [{ ...step, commit: current.commit }],
    [{ ...step, commit: 'not-an-id' }],
    [{ ...step, text: 'invalid' }],
    [{ ...step, text: base.text }],
    [{ ...step, text: current.text }],
    [{ ...step, text: local }],
    [{ ...step, extra: true }],
    Array.from({ length: 4 }, (_, i) => ({
      commit: id(27 + i),
      text: text.replace('8', String(21 + i)),
    })),
  ]) {
    mock(intermediate);
    await expect(
      checkTransfer(base, current, rejected, signal),
    ).rejects.toThrow(/^Could not verify the transfer/);
  }
});
