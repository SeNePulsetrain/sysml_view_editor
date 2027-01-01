import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '$lib/ui/primitives/button';
import { loadFlexo, type FlexoSnapshot } from './flexo-client';
import { FlexoTransfer, type Resolution } from './FlexoTransfer';
import type { Preview } from './flexo-transfer-client';
import { sourceDifference } from './flexo-difference';

type Load =
  | { stage: 'idle' | 'loading' | 'error' }
  | { stage: 'ready'; current: FlexoSnapshot; preview?: Preview };

export function SourcePane({
  title,
  commit,
  text,
  range,
  full,
}: {
  title: 'Local draft' | 'Flexo source' | 'Before' | 'After';
  commit: string;
  text: string;
  range: {
    start: number;
    length: number;
    field?: { start: number; length: number };
  } | null;
  full: boolean;
}) {
  const { start, length } = range ?? { start: 0, length: 0 };
  const source = text.replaceAll('\r\n', '\n');
  const end = start + length;
  const field = range?.field ?? { start, length };
  const fieldEnd = field.start + field.length;
  return (
    <section aria-label={title}>
      <div className="flexo-side-title">
        <strong>{title}</strong>
        <code title={commit}>
          {title === 'Local draft' ? 'Base' : 'Commit'} {commit.slice(0, 8)}
        </code>
      </div>
      {length || full ? (
        <pre tabIndex={0}>
          <code>
            {full && source.slice(0, start)}
            {source.slice(start, field.start)}
            {length > 0 && <mark>{source.slice(field.start, fieldEnd)}</mark>}
            {source.slice(fieldEnd, end)}
            {full && source.slice(end)}
          </code>
        </pre>
      ) : (
        <p>No lines in this range</p>
      )}
      {!source.endsWith('\n') && (full || end === source.length) && (
        <p>No final newline</p>
      )}
    </section>
  );
}

function Comparison({
  base,
  current,
  steps,
  local,
}: {
  base: FlexoSnapshot;
  current: FlexoSnapshot;
  steps: number;
  local: string;
}) {
  const [full, setFull] = useState(false);
  const delta = useMemo(
    () => sourceDifference(local, current.text),
    [local, current.text],
  );

  return (
    <>
      <p role="status">
        {steps > 0 ? 'Compared with the verified editable source. ' : ''}
        {steps > 1 ? `Checked ${steps} commits. ` : ''}
        {base.commit === current.commit
          ? 'Flexo is still at the base commit. '
          : ''}
        {!delta
          ? 'The source text matches. Saving remains blocked.'
          : !full
            ? `Showing the differing range from line ${delta.line}.`
            : 'Showing both complete files.'}
      </p>
      {delta && !current.canRename && (
        <p>
          Flexo generates this text from the model. Formatting and qualified
          names may differ.
        </p>
      )}
      <div className="flexo-source-pair">
        <SourcePane
          title="Local draft"
          commit={base.commit}
          text={local}
          range={delta && { start: delta.start, length: delta.local.length }}
          full={full || !delta}
        />
        <SourcePane
          title="Flexo source"
          commit={current.commit}
          text={current.text}
          range={delta && { start: delta.start, length: delta.remote.length }}
          full={full || !delta}
        />
      </div>
      {delta && (
        <Button variant="outline" onClick={() => setFull(!full)}>
          {full ? 'Show differing range' : 'Show full source'}
        </Button>
      )}
    </>
  );
}

export function FlexoComparison({
  base,
  local,
  resolution,
}: {
  resolution?: Resolution;
  base: FlexoSnapshot;
  local: string;
}) {
  const [load, setLoad] = useState<Load>({ stage: 'idle' });
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);
  async function refresh() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoad({ stage: 'loading' });
    try {
      const result = await loadFlexo(
        {
          project: { id: base.project, name: base.projectName },
          branch: { id: base.branch, name: base.branchName },
        },
        AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]),
      );
      if (!controller.signal.aborted)
        setLoad(
          result.snapshot
            ? { stage: 'ready', current: result.snapshot }
            : { stage: 'error' },
        );
    } catch {
      if (!controller.signal.aborted) setLoad({ stage: 'error' });
    }
  }
  return (
    <div className="flexo-comparison">
      <div className="flexo-compare-controls">
        <Button
          variant="outline"
          disabled={load.stage === 'loading' || resolution?.adopting}
          onClick={() => void refresh()}
        >
          {load.stage === 'idle' ? 'Compare with Flexo' : 'Refresh comparison'}
        </Button>
        <span>
          {base.projectName} / {base.branchName}
        </span>
      </div>
      {load.stage === 'loading' && (
        <p role="status">Reading the Flexo branch…</p>
      )}
      {load.stage === 'error' && (
        <p role="status">
          Could not load a matching Flexo snapshot. Your local copy is
          unchanged.
        </p>
      )}
      {load.stage === 'ready' && (
        <>
          <Comparison
            base={base}
            current={load.preview?.snapshot ?? load.current}
            steps={load.preview?.steps ?? 0}
            local={local}
          />
          {resolution && base.commit !== load.current.commit && (
            <FlexoTransfer
              base={base}
              current={load.current}
              resolution={resolution}
              preview={load.preview}
              setPreview={(preview) => setLoad({ ...load, preview })}
            />
          )}
        </>
      )}
    </div>
  );
}
