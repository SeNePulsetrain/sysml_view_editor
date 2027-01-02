import { useLayoutEffect, useRef, useState } from 'react';
import Type from 'typebox';
import { validator } from '$lib/contracts/validation';
import { Button } from '$lib/ui/primitives/button';
import { flexoCredentials, type FlexoSnapshot } from './flexo-client';

const id = Type.String({
  pattern: '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$',
  maxLength: 36,
});
const action = Type.Union([
  Type.Literal('proposed'),
  Type.Literal('rebased'),
  Type.Literal('reviewed'),
  Type.Literal('cancelled'),
  Type.Literal('requested'),
  Type.Literal('approved'),
  Type.Literal('saved'),
  Type.Literal('rejected'),
  Type.Literal('unknown'),
]);
const readPage = validator(
  Type.Array(
    Type.Object(
      {
        seq: Type.Integer({ minimum: 1, maximum: 99999999999999 }),
        time: Type.Integer({ minimum: 0, maximum: 8640000000000000 }),
        actor: Type.String({ pattern: '^[a-z][a-z0-9_-]{0,47}$' }),
        action,
        proposal: id,
        base: id,
        project: id,
        branch: id,
        library: id,
        from: id,
        to: id,
        related: Type.Union([Type.Null(), id]),
      },
      { additionalProperties: false },
    ),
    { maxItems: 25 },
  ),
  'Invalid review history',
);
type Rows = ReturnType<typeof readPage>;

async function readHistory(
  snapshot: FlexoSnapshot,
  before: number,
  signal: AbortSignal,
) {
  const res = await fetch('/flexo-api/library/audit?before=' + before, {
    mode: 'same-origin',
    credentials: flexoCredentials(),
    headers: { 'X-Flexo-Client': 'editor' },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  });
  if (res.status !== 200) throw new Error();
  const rows = readPage(await res.json());
  let upper = before || Number.MAX_SAFE_INTEGER;
  for (const item of rows) {
    if (
      item.project !== snapshot.project ||
      item.branch !== snapshot.branch ||
      item.seq >= upper ||
      (item.action === 'rebased' || item.action === 'saved') !==
        (item.related !== null)
    )
      throw new Error();
    upper = item.seq;
  }
  return rows;
}

export function FlexoReviewHistory({ snapshot }: { snapshot: FlexoSnapshot }) {
  const task = useRef<AbortController | null>(null);
  const [rows, setRows] = useState<Rows>();
  const [state, setState] = useState<'idle' | 'pending' | 'failed'>('idle');
  useLayoutEffect(() => () => task.current?.abort(), []);
  if (flexoCredentials() !== 'same-origin') return null;
  async function load(before: number) {
    if (task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setState('pending');
    try {
      const data = await readHistory(snapshot, before, controller.signal);
      if (controller.signal.aborted) return;
      setRows(data);
      setState('idle');
    } catch {
      if (controller.signal.aborted) return;
      setRows(undefined);
      setState('failed');
    } finally {
      task.current = null;
    }
  }
  const last = rows?.at(-1);
  return (
    <section
      className="flexo-review-history"
      aria-label="Branch review history"
    >
      <p>
        Only current proposals can be approved. Load a proposal before reviewing
        a change.
      </p>
      <Button
        type="button"
        variant="outline"
        aria-disabled={state === 'pending'}
        onClick={() => void load(0)}
      >
        {rows ? 'Latest events' : 'Review history'}
      </Button>
      {state === 'pending' && <p role="status">Reading review history…</p>}
      {state === 'failed' && (
        <p role="alert">Could not verify the review history.</p>
      )}
      {rows && state === 'idle' && (
        <>
          {rows.length === 0 ? (
            <p role="status">No review events on this page.</p>
          ) : (
            <p>Newest first. Only saved events confirm a commit.</p>
          )}
          {rows.map((item) => (
            <details key={item.seq}>
              <summary>
                {item.actor} · {item.action}
                <time dateTime={new Date(item.time).toISOString()}>
                  {new Date(item.time).toLocaleString()}
                </time>
              </summary>
              <dl>
                {(
                  [
                    ['Proposal', item.proposal],
                    ['Base', item.base],
                    ['Library', item.library],
                    ['From', item.from],
                    ['To', item.to],
                    [
                      item.action === 'saved' ? 'Commit' : 'Previous proposal',
                      item.related,
                    ],
                  ] as const
                ).map(
                  ([field, value]) =>
                    value && (
                      <div key={field}>
                        <dt>{field}</dt>
                        <dd>
                          <code>{value}</code>
                        </dd>
                      </div>
                    ),
                )}
              </dl>
            </details>
          ))}
          <div className="flexo-history-actions">
            {last && last.seq > 1 && (
              <Button
                type="button"
                variant="outline"
                onClick={() => void load(last.seq)}
              >
                Earlier events
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() => setRows(undefined)}
            >
              Hide history
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
