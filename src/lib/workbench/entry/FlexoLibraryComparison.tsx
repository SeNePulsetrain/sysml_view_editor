import {
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from 'react';
import { Button } from '$lib/ui/primitives/button';
import { Input } from '$lib/ui/primitives/input';
import {
  NativeSelect,
  NativeSelectOption,
} from '$lib/ui/primitives/native-select';
import { FlexoLibraryImpact } from './FlexoLibraryImpact';
import { FlexoLibraryProposals } from './FlexoLibraryProposals';
import type { FlexoSnapshot } from './flexo-client';
import {
  previewLibrary,
  libraryReviewState,
  reviewLibrary,
  expiredReview,
  libraryProblem,
  type LibraryReport as Report,
  type LibraryReview,
} from './flexo-library-client';

export type LibraryActions = {
  busy: boolean;
  confirm: (review: LibraryReview) => void;
  cancel: (review: LibraryReview) => void;
  invalidate: (message: string) => void;
};
type Review = 'pending' | { error: string } | Report;

export function FlexoLibraryComparison({
  snapshot,
  actions,
}: {
  snapshot: FlexoSnapshot;
  actions: LibraryActions;
}) {
  const [selection, setSelection] = useState({
    library: '',
    candidate: '',
    generation: 0,
  });
  function choose(library: string, candidate = '') {
    // Even the same proposal selected twice must start with no comparison or ticket.
    setSelection((previous) => ({
      library,
      candidate,
      generation: previous.generation + 1,
    }));
  }
  const projects = snapshot.directLibraries;
  const library = selection.library || projects?.[0];
  if (!library || !projects?.includes(library)) return null;
  return (
    <section
      className="flexo-library-change"
      aria-label="Preview a library change"
    >
      <h3>Preview a library change</h3>
      <p>
        {snapshot.canRepin
          ? 'Comparison is read-only. Updating requires two clean checks and only one changed library pin.'
          : 'Simulation only. Open local copy always uses the pinned commits.'}
      </p>
      {snapshot.canRepin && !actions.busy && (
        <FlexoLibraryProposals
          key={library}
          snapshot={snapshot}
          invalidate={actions.invalidate}
          onUse={choose}
        />
      )}
      {projects.length > 1 && (
        <label>
          Direct library project
          <NativeSelect
            value={library}
            disabled={actions.busy}
            onChange={(event) => choose(event.currentTarget.value)}
          >
            {projects.map((id) => (
              <NativeSelectOption value={id} key={id}>
                {id}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
      )}
      <CompareCommit
        key={selection.generation}
        initialCandidate={selection.candidate}
        snapshot={snapshot}
        library={library}
        actions={actions}
      />
    </section>
  );
}

function CompareCommit({
  initialCandidate,
  snapshot,
  library,
  actions,
}: {
  snapshot: FlexoSnapshot;
  initialCandidate: string;
  library: string;
  actions: LibraryActions;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const request = useRef<AbortController | null>(null);
  const focusAfterCancel = useRef(false);
  const [candidate, setCandidate] = useState(initialCandidate);
  useLayoutEffect(() => {
    if (initialCandidate) input.current?.focus();
  }, [initialCandidate]);
  const [review, setReview] = useState<Review>();
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!actions.busy && focusAfterCancel.current) {
      focusAfterCancel.current = false;
      input.current?.focus();
    }
  }, [actions.busy, review]);
  function clear() {
    request.current?.abort();
    request.current = null;
    setReview(undefined);
  }
  async function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (actions.busy) return;
    if (request.current) {
      clear();
      input.current?.focus();
      return;
    }
    const task = new AbortController();
    request.current = task;
    setReview('pending');
    try {
      const result = await previewLibrary(
        snapshot,
        library,
        candidate,
        AbortSignal.any([task.signal, AbortSignal.timeout(120000)]),
      );
      if (!task.signal.aborted) setReview(result);
    } catch (error) {
      if (task.signal.aborted) return;
      const hint =
        error instanceof Error
          ? error.message
          : 'Check the commit and try again.';
      setReview({ error: 'Could not compare commits. ' + hint });
      if (form.current?.contains(document.activeElement))
        input.current?.focus();
    } finally {
      if (request.current === task) request.current = null;
    }
  }
  const pending = review === 'pending';
  const report = review && !pending && 'preview' in review ? review : undefined;
  const eligibility = report && libraryReviewState(snapshot, report);
  const error =
    review && !pending && 'error' in review ? review.error : undefined;
  return (
    <>
      <form ref={form} onSubmit={compare}>
        <label htmlFor={id}>Candidate commit UUID</label>
        <Input
          ref={input}
          id={id}
          disabled={actions.busy}
          value={candidate}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          placeholder="Paste a different commit UUID"
          aria-describedby={error ? id + '-error' : undefined}
          onChange={(event) => {
            clear();
            setCandidate(event.target.value);
          }}
        />
        <Button type="submit" variant="outline" disabled={actions.busy}>
          {pending ? 'Stop comparison' : 'Compare commits'}
        </Button>
        {pending && <span role="status">Comparing commits…</span>}
        {actions.busy && !report && (
          <span role="status">Cancelling review…</span>
        )}
        {error && (
          <p role="alert" id={id + '-error'}>
            {error}
          </p>
        )}
      </form>
      {report && (
        <>
          <Comparison report={report} form={form} />
          {eligibility === 'multiple' && (
            <p role="status">
              This candidate also changes other library pins. Only the selected
              library can change.
            </p>
          )}
          {eligibility === 'ready' && (
            <LibraryUpdate
              snapshot={snapshot}
              report={report}
              actions={actions}
              cancel={(ticket) => {
                focusAfterCancel.current = true;
                clear();
                if (ticket !== 'pending') actions.cancel(ticket);
              }}
            />
          )}
        </>
      )}
    </>
  );
}

const rows = [
  ['diagnostics', 'Diagnostics'],
  ['errors', 'Errors'],
  ['warnings', 'Warnings'],
  ['references', 'Reference issues'],
  ['documents', 'Source files'],
] as const;
function Comparison({
  report,
  form,
}: {
  report: Report;
  form: RefObject<HTMLFormElement | null>;
}) {
  const { current, candidate, preview } = report;
  const affected = preview.direct.length + preview.indirect.length;
  const changes = preview.files.flatMap((file) =>
    (['added', 'removed', 'changed'] as const).flatMap((action) =>
      file[action].map((name) => ({ action, project: file.project, name })),
    ),
  );
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    // Do not steal focus if the user moved elsewhere while waiting.
    if (form.current?.contains(document.activeElement)) panel.current?.focus();
  }, [form]);
  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-label="Library comparison"
      className="flexo-library-result"
    >
      <strong
        role="status"
        className={candidate.clean ? undefined : 'has-diagnostics'}
      >
        {candidate.clean
          ? 'No candidate diagnostics'
          : 'Review candidate diagnostics'}
      </strong>
      <table aria-label="Commit checks">
        <thead>
          <tr>
            <th scope="col">Check</th>
            <th scope="col">Pinned</th>
            <th scope="col">Candidate</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([key, label]) => (
            <tr key={key}>
              <th scope="row">{label}</th>
              <td>{current[key]}</td>
              <td>{candidate[key]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        {affected} affected {affected === 1 ? 'project' : 'projects'} ·{' '}
        {preview.direct.length} direct · {preview.indirect.length} indirect
      </p>
      {changes.length ? (
        <details>
          <summary>
            {changes.length} changed {changes.length === 1 ? 'file' : 'files'}
          </summary>
          {changes.map(({ action, name, project }) => (
            <p key={JSON.stringify([action, name, project])}>
              <strong>{action}</strong> <code>{name}</code>
              <br />
              Project <code>{project}</code>
            </p>
          ))}
        </details>
      ) : (
        <p>No file changes</p>
      )}
    </section>
  );
}

function LibraryUpdate({
  snapshot,
  report,
  actions,
  cancel,
}: {
  snapshot: FlexoSnapshot;
  report: Report;
  actions: LibraryActions;
  cancel: (review: LibraryReview | 'pending') => void;
}) {
  const task = useRef<AbortController | null>(null);
  const panel = useRef<HTMLElement>(null);
  const [review, setReview] = useState<LibraryReview | 'pending'>();
  useLayoutEffect(() => () => task.current?.abort(), []);
  useEffect(() => {
    if (!review || review === 'pending' || actions.busy) return;
    const timeout = setTimeout(
      () => actions.invalidate(expiredReview),
      Math.max(0, review.expires - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [review, actions]);
  useEffect(() => {
    if (
      review &&
      review !== 'pending' &&
      panel.current?.contains(document.activeElement)
    )
      panel.current.scrollIntoView({ block: 'nearest' });
  }, [review]);

  async function check() {
    if (task.current || actions.busy) return;
    const controller = new AbortController();
    task.current = controller;
    panel.current?.focus();
    setReview('pending');
    try {
      const result = await reviewLibrary(snapshot, report, controller.signal);
      if (!controller.signal.aborted) setReview(result);
    } catch (error) {
      if (!controller.signal.aborted)
        actions.invalidate(libraryProblem(error, false));
    }
  }

  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-label="Library update"
      className="flexo-library-update"
    >
      {!review ? (
        <Button
          type="button"
          disabled={actions.busy}
          variant="outline"
          onClick={() => void check()}
        >
          Review library update
        </Button>
      ) : (
        <>
          {review === 'pending' ? (
            <p role="status">Verifying the library update…</p>
          ) : (
            <>
              <strong role="status">
                Confirming creates a commit on Flexo.
              </strong>
              <p>
                This changes the direct library pin on {snapshot.projectName} /{' '}
                {snapshot.branchName}. Your local work stays unchanged.
              </p>
              <dl>
                {review.identity && (
                  <>
                    <dt>Proposed by</dt>
                    <dd>{review.identity.author}</dd>
                    <dt>Proposal</dt>
                    <dd>
                      <code>{review.identity.proposal}</code>
                    </dd>
                  </>
                )}
                <dt>Base</dt>
                <dd>
                  <code>{review.target.base}</code>
                </dd>
                <dt>Library</dt>
                <dd>
                  <code>{review.target.library}</code>
                </dd>
                <dt>From</dt>
                <dd>
                  <code>{review.target.from}</code>
                </dd>
                <dt>To</dt>
                <dd>
                  <code>{review.target.to}</code>
                </dd>
              </dl>
              {review.details && (
                <FlexoLibraryImpact details={review.details} />
              )}
            </>
          )}
          <div className="dialog-actions">
            <Button
              type="button"
              variant="outline"
              disabled={actions.busy}
              onClick={() => cancel(review)}
            >
              Cancel review
            </Button>
            {review !== 'pending' && (
              <Button
                type="button"
                disabled={actions.busy}
                onClick={() => actions.confirm(review)}
              >
                Confirm library update
              </Button>
            )}
          </div>
          {actions.busy && (
            <p role="status">Creating the commit. Keep this window open…</p>
          )}
        </>
      )}
    </section>
  );
}
