import { useEffect, useRef, useState } from 'react';
import { Button } from '$lib/ui/primitives/button';
import type { ViewPresentation } from '$lib/workspace/views';
import { readLayoutSteps, transferLayout } from './layout-transfer';
import { exchangeLayout, type SharedView } from './flexo-layout-client';
import type { LayoutRevision } from './shared-view';

export type StageLayout = (
  current: LayoutRevision,
  proposal: ViewPresentation,
) => void;

type Candidate = {
  current: LayoutRevision;
  proposal: ViewPresentation;
  same: boolean;
};

export function CompareMoves({
  shared,
  preview,
  onStage,
}: {
  shared: SharedView;
  preview: ViewPresentation;
  onStage: StageLayout;
}) {
  const [candidate, setCandidate] = useState<Candidate>();
  const [message, setMessage] = useState('');
  const [checking, setChecking] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const { snapshot, revision } = shared;
  if (
    revision.kind === 'structure' ||
    !revision.version ||
    revision.version !== revision.latest
  )
    return null;

  async function compare() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setMessage('');
    setChecking(true);
    try {
      const current = await exchangeLayout(snapshot, revision, signal);
      const intermediate = await readLayoutSteps(
        revision,
        current,
        (version) => exchangeLayout(snapshot, revision, signal, version),
        signal,
      );
      if (signal.aborted) return;
      const result = transferLayout(revision, preview, current, intermediate);
      if (result.kind === 'unsupported') throw new Error();
      if (result.kind === 'conflict') {
        setMessage(
          'Both editors moved the same symbol. Keep a copy and reopen the saved layout before choosing its position.',
        );
        return;
      }
      const same = result.kind === 'same';
      setCandidate({
        current,
        proposal: same ? current.presentation! : result.presentation,
        same,
      });
    } catch {
      if (!signal.aborted)
        setMessage(
          'Could not compare these layouts. Keep your local copy and reopen the branch.',
        );
    } finally {
      pending.current = null;
      if (!signal.aborted) setChecking(false);
    }
  }
  function stage() {
    if (!candidate) return;
    try {
      onStage(candidate.current, candidate.proposal);
    } catch {
      setCandidate(undefined);
      setMessage(
        'The local view changed. Close this dialog and check your layout again.',
      );
    }
  }
  if (!candidate)
    return (
      <>
        <Button
          variant="outline"
          disabled={checking}
          onClick={() => void compare()}
        >
          {checking ? 'Checking positions…' : 'Compare moves'}
        </Button>
        {message && <p role="status">{message}</p>}
      </>
    );
  return (
    <>
      <p role="status">
        Layout {candidate.current.version}{' '}
        {candidate.same
          ? 'already includes your moves. Open it locally.'
          : 'changed different positions. Check the combined diagram locally, then use Save layout to review a new version.'}
      </p>
      <Button variant="outline" onClick={stage}>
        {candidate.same ? 'Open latest layout' : 'Open combined layout'}
      </Button>
    </>
  );
}
