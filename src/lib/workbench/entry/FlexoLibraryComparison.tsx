import {
  useEffect,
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
import type { FlexoSnapshot } from './flexo-client';
import { previewLibrary } from './flexo-library-client';

type Report = Awaited<ReturnType<typeof previewLibrary>>;
type Review = 'pending' | { error: string } | Report;

export function FlexoLibraryComparison({
  snapshot,
}: {
  snapshot: FlexoSnapshot;
}) {
  const [selected, setSelected] = useState('');
  const projects = snapshot.directLibraries;
  const library = selected || projects?.[0];
  if (!library || !projects?.includes(library)) return null;
  return (
    <section
      className="flexo-library-change"
      aria-label="Preview a library change"
    >
      <h3>Preview a library change</h3>
      <p>Simulation only. Open local copy always uses the pinned commits.</p>
      {projects.length > 1 && (
        <label>
          Direct library project
          <NativeSelect
            value={library}
            onChange={(event) => setSelected(event.currentTarget.value)}
          >
            {projects.map((id) => (
              <NativeSelectOption value={id} key={id}>
                {id}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
      )}
      <CompareCommit key={library} snapshot={snapshot} library={library} />
    </section>
  );
}

function CompareCommit({
  snapshot,
  library,
}: {
  snapshot: FlexoSnapshot;
  library: string;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const request = useRef<AbortController | null>(null);
  const [candidate, setCandidate] = useState('');
  const [review, setReview] = useState<Review>();
  useEffect(() => () => request.current?.abort(), []);
  function clear() {
    request.current?.abort();
    request.current = null;
    setReview(undefined);
  }
  async function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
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
  const error =
    review && !pending && 'error' in review ? review.error : undefined;
  return (
    <>
      <form ref={form} onSubmit={compare}>
        <label htmlFor={id}>Candidate commit UUID</label>
        <Input
          ref={input}
          id={id}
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
        <Button type="submit" variant="outline">
          {pending ? 'Stop comparison' : 'Compare commits'}
        </Button>
        {pending && <span role="status">Comparing commits…</span>}
        {error && (
          <p role="alert" id={id + '-error'}>
            {error}
          </p>
        )}
      </form>
      {review && !pending && 'preview' in review && (
        <Comparison report={review} form={form} />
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
