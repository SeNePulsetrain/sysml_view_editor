import { useEffect, useState } from 'react';
import { Diagram } from '../diagrams/Diagram';
import { compareDiagrams } from './flexo-history-diagrams';
import type { HistoryChange } from './flexo-history';

type Pair = Awaited<ReturnType<typeof compareDiagrams>>;

function Preview({
  label,
  preview,
}: {
  label: 'Before' | 'After';
  preview: Pair['before'];
}) {
  return (
    <figure
      aria-label={label + ' diagram'}
      className={preview.absent ? 'absent' : undefined}
    >
      <figcaption>
        {label} · <span>{preview.qualified}</span>
        {preview.absent ? ' · Not yet present' : ''}
      </figcaption>
      <div className="review-diagram">
        <Diagram
          embedded
          disabled
          view={preview.view}
          exploration={preview.view.request}
          selectedSymbol={preview.target}
          busy={false}
          layoutMode="diagram"
          onSelect={() => undefined}
          onMove={() => undefined}
        />
      </div>
    </figure>
  );
}

export function HistoryDiagrams({ item }: { item: HistoryChange }) {
  const [pair, setPair] = useState<Pair>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    compareDiagrams(item, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setPair(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [item]);
  if (failed)
    return (
      <p role="alert">
        Could not evaluate both diagrams. The verified source changes remain
        available.
      </p>
    );
  if (!pair) return <p role="status">Evaluating both model versions…</p>;
  return (
    <div className="flexo-history-diagrams">
      <Preview label="Before" preview={pair.before} />
      <Preview label="After" preview={pair.after} />
    </div>
  );
}
