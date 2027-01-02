import { FlexoReviewHistory } from './FlexoReviewHistory';
import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '$lib/ui/primitives/button';
import {
  NativeSelect,
  NativeSelectOption,
} from '$lib/ui/primitives/native-select';
import type { FlexoSnapshot } from './flexo-client';
import { loadProposals, type Proposals } from './flexo-library-proposals';

type Props = {
  snapshot: FlexoSnapshot;
  invalidate: (message: string) => void;
  onUse: (library: string, commit: string) => void;
};

export function FlexoLibraryProposals({ snapshot, invalidate, onUse }: Props) {
  const request = useRef<AbortController | null>(null);
  const [results, setResults] = useState<Proposals | 'pending' | 'failed'>();
  useLayoutEffect(() => () => request.current?.abort(), []);
  async function load() {
    if (request.current) return;
    const task = new AbortController();
    request.current = task;
    setResults('pending');
    try {
      const loaded = await loadProposals(
        snapshot,
        AbortSignal.any([task.signal, AbortSignal.timeout(30_000)]),
      );
      if (task.signal.aborted) return;
      if (loaded === 'stale')
        invalidate(
          'These proposals do not match the current branch commit. Reload the branch and load proposals again.',
        );
      else setResults(loaded);
    } catch {
      if (!task.signal.aborted) setResults('failed');
    } finally {
      request.current = null;
    }
  }
  return (
    <section className="flexo-library-proposals" aria-label="Library proposals">
      <FlexoReviewHistory key={snapshot.commit} snapshot={snapshot} />
      <Button
        type="button"
        variant="outline"
        aria-disabled={results === 'pending'}
        onClick={() => void load()}
      >
        Load proposals
      </Button>
      {results === 'pending' && <p role="status">Loading proposals…</p>}
      {results === 'failed' && (
        <p role="alert">
          Could not verify the proposals. Check access or enter a candidate
          manually.
        </p>
      )}
      {results &&
        typeof results !== 'string' &&
        (results.length === 0 ? (
          <p role="status">No proposals for this branch.</p>
        ) : (
          <ProposalPreview
            proposals={results}
            onUse={(library, commit) => {
              setResults(undefined);
              onUse(library, commit);
            }}
          />
        ))}
    </section>
  );
}

function ProposalPreview({
  proposals,
  onUse,
}: {
  proposals: Proposals;
  onUse: Props['onUse'];
}) {
  const [selected, setSelected] = useState('');
  const current =
    proposals.find((item) => item.id === selected) ?? proposals[0]!;
  return (
    <div className="flexo-proposal-preview">
      <p role="status">
        {proposals.length === 1
          ? '1 proposal'
          : proposals.length + ' proposals'}{' '}
        available. Use a proposal to fill the fields, then compare commits
        separately.
      </p>
      {proposals.length > 1 && (
        <label>
          Proposal
          <NativeSelect
            value={current.id}
            onChange={(event) => setSelected(event.currentTarget.value)}
          >
            {proposals.map((item, index) => (
              <NativeSelectOption value={item.id} key={item.id}>
                {index + 1} · {item.id.slice(0, 8)}…{item.id.slice(-12)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
      )}
      <dl aria-live="polite">
        {current.author && (
          <>
            <dt>Proposed by</dt>
            <dd>{current.author}</dd>
          </>
        )}
        <dt>Proposal</dt>
        <dd>
          <code>{current.id}</code>
        </dd>
        <dt>Library</dt>
        <dd>
          <code>{current.library}</code>
        </dd>
        <dt>From</dt>
        <dd>
          <code>{current.from}</code>
        </dd>
        <dt>To</dt>
        <dd>
          <code>{current.to}</code>
        </dd>
      </dl>
      {current.impact && (
        <p aria-live="polite">
          <strong>Views</strong> · {current.impact.current.views} current ·{' '}
          {current.impact.changed} changed · {current.impact.added} added ·{' '}
          {current.impact.candidate.views} total
        </p>
      )}
      <Button
        type="button"
        variant="outline"
        onClick={() => onUse(current.library, current.to)}
      >
        Use proposal
      </Button>
    </div>
  );
}
