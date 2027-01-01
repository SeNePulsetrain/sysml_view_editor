import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '$lib/ui/primitives/button';
import type { FlexoSnapshot } from './flexo-client';
import type { FlexoReview } from './flexo-save-client';
import {
  checkTransfer,
  acceptTransfer,
  type Preview,
  type StagedTransfer,
} from './flexo-transfer-client';

export type Resolution = {
  review: FlexoReview;
  adopting: boolean;
  onAdopting: (pending: boolean) => void;
  onStage: (change: StagedTransfer) => void;
};

const messages = {
  independent:
    'You changed different fields. Keep your change to include both edits.',
  conflict: 'Both edits changed the same field. Choose which version to use.',
  same: 'Flexo already contains your change. You can update your local base without saving again.',
  unavailable:
    'Only the verified Flexo source is available. Download your edits before replacing them.',
};

export function FlexoTransfer({
  base,
  current,
  resolution,
  preview,
  setPreview,
}: {
  preview?: Preview;
  setPreview: (next?: Preview) => void;
  base: FlexoSnapshot;
  current: FlexoSnapshot;
  resolution: Resolution;
}) {
  const { review, adopting, onAdopting, onStage } = resolution;
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState('');
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);
  async function run(choice?: string) {
    if (request.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setMessage('');
    try {
      if (choice && preview) {
        onAdopting(true);
        await acceptTransfer(preview, signal);
        if (!signal.aborted)
          onStage({ base, review, snapshot: preview.snapshot, text: choice });
      } else {
        setChecking(true);
        const result = await checkTransfer(base, current, review, signal);
        if (!signal.aborted) setPreview(result);
      }
    } catch (error) {
      if (!signal.aborted) {
        setPreview(undefined);
        setMessage(
          error instanceof Error
            ? error.message
            : 'Could not check the new base.',
        );
      }
    } finally {
      request.current = null;
      if (!signal.aborted) {
        setChecking(false);
        if (choice) onAdopting(false);
      }
    }
  }
  const transfer = preview?.transfer;
  const local =
    transfer && transfer.kind !== 'same' ? transfer.text : undefined;
  return (
    <section className="flexo-transfer" aria-label="Transfer change">
      {message && <p role="status">{message}</p>}
      {!preview ? (
        <div className="flexo-compare-controls">
          <span>Check whether your edit can be applied to this commit.</span>
          <Button disabled={checking} onClick={() => void run()}>
            {checking ? 'Checking transfer…' : 'Check transfer'}
          </Button>
        </div>
      ) : (
        <>
          <strong role="status">
            {messages[transfer?.kind ?? 'unavailable']}
          </strong>
          <p>
            Your choice updates this copy only. If the draft changes, review and
            apply it. Saving to Flexo needs a separate confirmation.
          </p>
          {local && (
            <details>
              <summary>Preview with my change</summary>
              <pre tabIndex={0}>
                <code>{local}</code>
              </pre>
            </details>
          )}
          <details>
            <summary>Preview Flexo source</summary>
            <pre tabIndex={0}>
              <code>{preview.snapshot.text}</code>
            </pre>
          </details>
          <div className="flexo-compare-controls">
            <Button
              variant="outline"
              disabled={adopting}
              onClick={() => void run(preview.snapshot.text)}
            >
              Use Flexo source
            </Button>
            {local && (
              <Button disabled={adopting} onClick={() => void run(local)}>
                Keep my change
              </Button>
            )}
          </div>
          {adopting && (
            <p role="status">
              Verifying the branch and updating your local base…
            </p>
          )}
        </>
      )}
    </section>
  );
}
