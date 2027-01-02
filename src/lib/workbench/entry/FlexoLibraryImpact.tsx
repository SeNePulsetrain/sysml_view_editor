import type { LibraryReview } from './flexo-library-client';

type Details = NonNullable<LibraryReview['details']>;
type Entry = Details['types'][number] | Details['views'][number];

function ImpactList({
  label,
  entries,
  empty,
  summary,
}: {
  label: string;
  entries: readonly Entry[];
  empty: string;
  summary?: Details['summary'];
}) {
  if (!entries.length) return <p>{empty}</p>;
  return (
    <div>
      <h5>
        {label} ({entries.length})
      </h5>
      {summary && (
        <p>
          {summary.changed} changed · {summary.added} added ·{' '}
          {summary.unchanged} unchanged
        </p>
      )}
      <ul aria-label={label} tabIndex={0}>
        {entries.map((entry) => {
          const name = 'view' in entry ? entry.view : entry.name;
          return (
            <li key={name}>
              <span>{entry.status}</span>
              <code dir="auto">{name}</code>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function FlexoLibraryImpact({ details }: { details: Details }) {
  const { summary, views, types, usages } = details;
  const orderedViews = views
    .slice()
    .sort(
      (a, b) =>
        Number(a.status === 'unchanged') - Number(b.status === 'unchanged'),
    );
  return (
    <section aria-label="Library impact" className="flexo-library-impact">
      <h4>Library impact</h4>
      <ImpactList
        label="Part definitions"
        entries={types}
        empty="No changes reported for part definitions."
      />
      <ImpactList
        label="Part usages"
        entries={usages}
        empty="No changes reported for part usages."
      />
      <ImpactList
        label="Views"
        entries={orderedViews}
        summary={summary}
        empty="No views to compare."
      />
    </section>
  );
}
