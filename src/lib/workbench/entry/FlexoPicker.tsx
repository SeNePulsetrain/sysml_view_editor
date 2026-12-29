import { useEffect, useId, useRef, useState } from 'react';
import { Database, Download, GitCommitHorizontal } from 'lucide-react';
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
import { FlexoImport } from './FlexoImport';
import './FlexoPicker.css';

export type { FlexoSnapshot } from './flexo-client';
type Props = {
  busy: boolean;
  onOpen: (snapshot: FlexoSnapshot) => void;
};

export function FlexoPicker({ busy, onOpen }: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);
  const labEnabled =
    !!document.querySelector('meta[name="flexo-gateway"][content="enabled"]') &&
    !!document.querySelector('meta[name="flexo-import"][content="enabled"]');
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
        onClose={close}
      >
        {open && (
          <FlexoForm
            labEnabled={labEnabled}
            busy={busy}
            onCancel={close}
            onOpen={(snapshot) => {
              close();
              onOpen(snapshot);
            }}
          />
        )}
      </Dialog>
    </div>
  );
}

type State = FlexoData & { selection: FlexoSelection; error?: string };

function useFlexo() {
  const [state, setState] = useState<State>({ selection: {} });
  const { selection } = state;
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
  return { state, select };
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

function Preview({ state, retry }: { state: State; retry: () => void }) {
  const { projects, branches, selection, snapshot, error } = state;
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

function SnapshotDownload({
  snapshot,
  busy,
}: {
  snapshot: FlexoSnapshot;
  busy: boolean;
}) {
  const hint = useId();
  const [failed, setFailed] = useState(false);
  function download() {
    try {
      const link = document.createElement('a');
      const url = URL.createObjectURL(
        new Blob([snapshot.text], { type: 'text/plain;charset=utf-8' }),
      );
      // Keep the URL alive while the browser starts downloading, even if the dialog closes.
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      link.href = url;
      link.download = `model-${snapshot.commit.slice(0, 8)}.sysml`;
      link.click();
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  return (
    <div className="flexo-download">
      <p id={hint}>
        Saved source only. Local edits and layout stay in the editor.
      </p>
      <Button
        type="button"
        variant="outline"
        aria-describedby={hint}
        disabled={busy}
        onClick={download}
      >
        <Download aria-hidden="true" />
        Download .sysml
      </Button>
      {failed && (
        <p role="alert">Could not prepare the source download. Try again.</p>
      )}
    </div>
  );
}

function FlexoForm({
  labEnabled,
  busy,
  onOpen,
  onCancel,
}: Props & { labEnabled: boolean; onCancel: () => void }) {
  const { state, select } = useFlexo();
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
      {labEnabled && snapshot?.canExtend && (
        <SnapshotDownload snapshot={snapshot} busy={busy} />
      )}
      <div className="dialog-actions">
        <Button variant="outline" onClick={onCancel}>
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
