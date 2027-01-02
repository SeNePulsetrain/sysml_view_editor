import { useEffect, useId, useRef, useState } from 'react';
import { Database, GitCommitHorizontal } from 'lucide-react';
import { Dialog } from '$lib/ui/Dialog';
import { Button } from '$lib/ui/primitives/button';
import {
  NativeSelect,
  NativeSelectOption,
} from '$lib/ui/primitives/native-select';
import {
  loadFlexo,
  type FlexoChoice,
  type FlexoData,
  type FlexoSelection,
  type FlexoSnapshot,
} from './flexo-client';
import { ViewPicker } from './FlexoViews';
import {
  FlexoLibraryComparison,
  type LibraryActions,
} from './FlexoLibraryComparison';
import {
  confirmLibrary,
  cancelLibraryReview,
  libraryProblem,
  type LibraryReview,
} from './flexo-library-client';
import type { SharedView } from './flexo-layout-client';
import { flexoLabEnabled, FlexoSourceDownload } from './FlexoSourceDownload';
import { FlexoImport } from './FlexoImport';
import { acceptTransfer } from './flexo-transfer-client';
import './FlexoPicker.css';

export type { FlexoSnapshot } from './flexo-client';
type Props = {
  busy: boolean;
  onOpen: (snapshot: FlexoSnapshot, shared?: SharedView) => void;
};

export function FlexoPicker({ busy, onOpen }: Props) {
  const [open, setOpen] = useState(false);
  const [updating, setUpdating] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);
  const labEnabled = flexoLabEnabled();
  return (
    <div className="flexo-launch">
      <Database aria-hidden="true" size={18} />
      <div>
        <strong>Flexo repository</strong>
        <span>Start from a branch and edit a local copy.</span>
      </div>
      <Button
        ref={trigger}
        variant="outline"
        aria-haspopup="dialog"
        disabled={busy}
        onClick={() => setOpen(true)}
      >
        Open from Flexo
      </Button>
      {labEnabled && (
        <FlexoImport
          busy={busy}
          onBrowse={() => {
            trigger.current?.focus();
            setOpen(true);
          }}
        />
      )}
      <Dialog
        open={open}
        title="Open from Flexo"
        fallbackFocus={trigger}
        onClose={() => {
          if (!updating) close();
        }}
      >
        {open && (
          <FlexoForm
            labEnabled={labEnabled}
            busy={busy || updating}
            onUpdating={setUpdating}
            onCancel={close}
            onOpen={(snapshot, shared) => {
              close();
              onOpen(snapshot, shared);
            }}
          />
        )}
      </Dialog>
    </div>
  );
}

type LibraryResult = { commit: string } | { error: string };
type State = FlexoData & {
  selection: FlexoSelection;
  error?: string;
  libraryResult?: LibraryResult;
};

function useFlexo(onUpdating: (value: boolean) => void) {
  const [state, setState] = useState<State>({ selection: {} });
  const { selection } = state;
  const updateRequest = useRef<AbortController | null>(null);
  useEffect(() => () => updateRequest.current?.abort(), []);
  function finishLibrary(
    snapshot: FlexoSnapshot,
    libraryResult: LibraryResult,
  ) {
    // A write or an uncertain result invalidates the displayed pins and local-open action.
    setState((current) =>
      current.snapshot === snapshot
        ? { ...current, snapshot: undefined, libraryResult }
        : current,
    );
  }
  async function finishReview(
    review: LibraryReview,
    operation: 'cancel' | 'confirm',
  ) {
    if (updateRequest.current || state.snapshot !== review.snapshot) return;
    const controller = new AbortController();
    const { signal } = controller;
    updateRequest.current = controller;
    onUpdating(true);
    try {
      if (operation === 'cancel') {
        await cancelLibraryReview(review, signal);
        return;
      }
      const commit = await confirmLibrary(review, signal);
      if (!signal.aborted) finishLibrary(review.snapshot, { commit });
    } catch (error) {
      if (!signal.aborted)
        finishLibrary(review.snapshot, {
          error:
            operation === 'cancel'
              ? 'Review closed locally. Flexo did not confirm cancellation. Reload the branch before comparing again.'
              : libraryProblem(error, true),
        });
    } finally {
      updateRequest.current = null;
      if (!signal.aborted) onUpdating(false);
    }
  }
  async function update() {
    const { snapshot } = state;
    if (!snapshot?.update || updateRequest.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    updateRequest.current = controller;
    onUpdating(true);
    try {
      await acceptTransfer(
        { snapshot, ticket: snapshot.update.ticket },
        signal,
      );
      const fresh = await loadFlexo(
        selection,
        AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
      );
      if (
        !fresh.snapshot?.canResolve ||
        fresh.snapshot.commit !== snapshot.commit ||
        fresh.snapshot.text !== snapshot.text
      )
        throw new Error();
      if (!signal.aborted)
        setState((current) =>
          current.snapshot === snapshot ? { ...current, ...fresh } : current,
        );
    } catch {
      if (!signal.aborted)
        setState((current) =>
          current.snapshot === snapshot
            ? {
                ...current,
                snapshot: undefined,
                error:
                  'Could not confirm the local checkpoint. Read the branch again or restart the launcher.',
              }
            : current,
        );
    } finally {
      updateRequest.current = null;
      if (!signal.aborted) onUpdating(false);
    }
  }
  useEffect(() => {
    const request = new AbortController();
    function finish(update: FlexoData & { error?: string }) {
      if (!request.signal.aborted) {
        setState((current) =>
          current.selection === selection ? { ...current, ...update } : current,
        );
      }
    }
    loadFlexo(selection, request.signal).then(finish, (error: unknown) => {
      finish({
        error:
          error instanceof Error ? error.message : 'Could not load Flexo data.',
      });
    });
    return () => request.abort();
  }, [selection]);
  function select(next: FlexoSelection) {
    // Drop the previous preview immediately, even when reselecting a branch.
    setState({
      selection: next,
      projects: next.project ? state.projects : undefined,
      incomplete: next.project ? state.incomplete : undefined,
      branches: next.branch ? state.branches : undefined,
    });
  }
  return { state, select, update, finishLibrary, finishReview };
}

function ChoiceField({
  label,
  items,
  value,
  onChange,
  disabled,
}: {
  label: 'Project' | 'Branch';
  items?: readonly FlexoChoice[];
  value?: FlexoChoice;
  onChange: (item: FlexoChoice) => void;
  disabled: boolean;
}) {
  const id = useId();
  const names = new Set<string>();
  const duplicate = new Set<string>();
  for (const item of items ?? []) {
    if (names.has(item.name)) duplicate.add(item.name);
    names.add(item.name);
  }
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <NativeSelect
        id={id}
        disabled={disabled || items?.length === 0}
        value={value?.id ?? ''}
        title={value?.name}
        onChange={(event) => {
          const item = items?.find(
            (option) => option.id === event.currentTarget.value,
          );
          if (item) onChange(item);
        }}
      >
        <NativeSelectOption value="" disabled>
          Choose a {label.toLowerCase()}
        </NativeSelectOption>
        {items?.map((item) => (
          <NativeSelectOption key={item.id} value={item.id}>
            {duplicate.has(item.name) ? `${item.name} · ${item.id}` : item.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </>
  );
}

function ReloadLibrary({
  result,
  reload,
}: {
  result: LibraryResult;
  reload: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => button.current?.focus(), []);
  return (
    <div className="flexo-library-reload">
      {'error' in result ? (
        <p id={id} role="alert">
          {result.error}
        </p>
      ) : (
        <p id={id} role="status">
          Library updated on Flexo. New branch commit{' '}
          <code>{result.commit}</code>. Reload the branch to open the updated
          files.
        </p>
      )}
      <Button ref={button} aria-describedby={id} onClick={reload}>
        Reload branch
      </Button>
    </div>
  );
}

function Preview({ state, retry }: { state: State; retry: () => void }) {
  const { projects, branches, selection, snapshot, error } = state;
  if (state.libraryResult)
    return <ReloadLibrary result={state.libraryResult} reload={retry} />;
  const empty =
    projects?.length === 0
      ? 'No projects available.'
      : branches?.length === 0
        ? 'No branches in this project.'
        : '';
  if (error || empty)
    return (
      <div className="flexo-message">
        <span role={error ? 'alert' : 'status'}>{error || empty}</span>
        <Button variant="outline" onClick={retry}>
          Retry
        </Button>
      </div>
    );
  if (snapshot)
    return (
      <div className="flexo-preview" role="status">
        <strong>
          <GitCommitHorizontal size={16} aria-hidden="true" />
          Commit
        </strong>
        <code>{snapshot.commit}</code>
        <span>
          {snapshot.count.toLocaleString('en-US')}{' '}
          {snapshot.count === 1 ? 'element' : 'elements'}
        </span>
      </div>
    );
  const loading = selection.branch
    ? 'Reading branch snapshot…'
    : !projects
      ? 'Loading projects…'
      : selection.project && !branches
        ? 'Loading branches…'
        : '';
  return loading ? (
    <p role="status" className="flexo-message">
      {loading}
    </p>
  ) : null;
}

function LibraryPreview({
  snapshot,
  actions,
}: {
  snapshot: FlexoSnapshot;
  actions: LibraryActions;
}) {
  const [previewKey, setPreviewKey] = useState(0);
  const pins = snapshot.sources?.revisions.slice(1);
  if (!pins?.length) return null;
  return (
    <details
      className="flexo-libraries"
      key={snapshot.commit}
      onToggle={(event) => {
        if (!event.currentTarget.open) setPreviewKey((key) => key + 1);
      }}
    >
      <summary
        aria-disabled={actions.busy}
        onClick={(event) => {
          if (actions.busy) event.preventDefault();
        }}
      >
        {pins.length === 1
          ? '1 pinned library'
          : pins.length + ' pinned libraries'}
      </summary>
      <p>
        These versions open as local files. Editing them does not update the
        libraries.
      </p>
      <ul>
        {pins.map(({ project, commit }) => (
          <li key={project}>
            Project <code>{project}</code>
            Commit <code>{commit}</code>
            {snapshot.directLibraries &&
              !snapshot.directLibraries.includes(project) && (
                <small>Indirect library</small>
              )}
          </li>
        ))}
      </ul>
      <FlexoLibraryComparison
        key={previewKey}
        snapshot={snapshot}
        actions={actions}
      />
    </details>
  );
}

function SnapshotDownload({
  snapshot,
  busy,
}: {
  snapshot: FlexoSnapshot;
  busy: boolean;
}) {
  const hint = useId();
  return (
    <div className="flexo-download">
      <p id={hint}>
        Saved source only. Local edits and layout stay in the editor.
      </p>
      <FlexoSourceDownload version={snapshot} busy={busy} hint={hint} />
    </div>
  );
}

function CheckpointReview({
  snapshot,
  update,
  busy,
}: {
  snapshot: FlexoSnapshot;
  update: () => void;
  busy: boolean;
}) {
  const versions = snapshot.update?.previous;
  if (!versions) return null;
  return (
    <section className="flexo-update" aria-label="Local checkpoint">
      <strong>
        {versions.length} new {versions.length === 1 ? 'commit' : 'commits'}{' '}
        since your local checkpoint
      </strong>
      <p>
        Update the local checkpoint to enable saving to Flexo. You can also open
        a local copy and keep your edits here. Updating the checkpoint leaves
        the server and your workspace unchanged.
      </p>
      <details>
        <summary>Review source versions</summary>
        <section aria-label="Source versions">
          {[...versions, snapshot].map(({ commit, text }, index) => (
            <div key={commit}>
              <strong>
                {index === 0
                  ? 'Local checkpoint'
                  : index === versions.length
                    ? 'Latest on Flexo'
                    : 'Intermediate commit'}{' '}
                <code>{commit.slice(0, 8)}</code>
              </strong>
              <pre tabIndex={0}>
                <code>{text}</code>
              </pre>
            </div>
          ))}
        </section>
      </details>
      <Button disabled={busy} onClick={update}>
        {busy ? 'Updating checkpoint…' : 'Update local checkpoint'}
      </Button>
    </section>
  );
}

function FlexoForm({
  labEnabled,
  busy,
  onOpen,
  onCancel,
  onUpdating,
}: Props & {
  labEnabled: boolean;
  onCancel: () => void;
  onUpdating: (updating: boolean) => void;
}) {
  const { state, select, update, finishLibrary, finishReview } =
    useFlexo(onUpdating);
  const {
    selection: { project, branch },
    projects,
    branches,
    snapshot,
  } = state;
  return (
    <div className="flexo-picker">
      <p>
        Flexo generates a local copy. Original comments and diagram positions
        may be missing.
        {state.snapshot?.canRename
          ? state.snapshot.canAppend
            ? ' Choose Edit drawing to add a part, rename it or change its type. Apply locally, then choose Save to Flexo.'
            : ' Choose Edit drawing to rename a part. Review and apply locally, then choose Save to Flexo.'
          : ' Editing the copy leaves the server unchanged.'}
      </p>
      {labEnabled && state.incomplete && (
        <p className="flexo-incomplete" role="alert">
          Some projects could not be verified and are hidden. Check the launcher
          before creating another project. Do not repeat an interrupted import.
        </p>
      )}
      <ChoiceField
        label="Project"
        items={projects}
        value={project}
        disabled={busy}
        onChange={(next) => select({ project: next })}
      />
      <ChoiceField
        label="Branch"
        items={branches}
        value={branch}
        disabled={busy || !branches}
        onChange={(next) => select({ project, branch: next })}
      />
      <Preview state={state} retry={() => select({ project, branch })} />
      {snapshot && (
        <LibraryPreview
          snapshot={snapshot}
          actions={{
            busy,
            confirm: (review) => void finishReview(review, 'confirm'),
            cancel: (review) => void finishReview(review, 'cancel'),
            invalidate: (error) => finishLibrary(snapshot, { error }),
          }}
        />
      )}
      {labEnabled && snapshot?.update && (
        <CheckpointReview
          snapshot={snapshot}
          busy={busy}
          update={() => void update()}
        />
      )}
      {labEnabled && snapshot?.canExtend && (
        <SnapshotDownload snapshot={snapshot} busy={busy} />
      )}
      {labEnabled && snapshot?.canShareViews && (
        <ViewPicker
          key={snapshot.commit}
          snapshot={snapshot}
          disabled={busy}
          onOpen={(view) => onOpen(snapshot, view)}
        />
      )}
      <div className="dialog-actions">
        <Button variant="outline" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          disabled={busy || !snapshot}
          onClick={() => {
            if (snapshot) onOpen(snapshot);
          }}
        >
          Open local copy
        </Button>
      </div>
    </div>
  );
}
