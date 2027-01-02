import { useEffect, useRef, useState } from 'react';
import { PanelsTopLeft } from 'lucide-react';
import { Dialog } from '$lib/ui/Dialog';
import { Button } from '$lib/ui/primitives/button';
import {
  NativeSelect,
  NativeSelectOption,
} from '$lib/ui/primitives/native-select';
import type { WorkspaceState } from '$lib/workspace/createWorkspace';
import type { ViewPresentation } from '$lib/workspace/views';
import { retainRecentLayout, type RetainedLayout } from './flexo-layout-retain';
import { parseStructure } from './drawing-source';
import type { FlexoSnapshot } from './flexo-client';
import {
  exchangeLayout,
  LayoutConflict,
  captureLayout,
  type SharedView,
} from './flexo-layout-client';
import { CompareMoves, type StageLayout } from './CompareMoves';
import type { LayoutKey, LayoutRevision } from './shared-view';

type PickerProps = {
  snapshot: FlexoSnapshot;
  disabled: boolean;
  onOpen: (view: SharedView) => void;
};

export function ViewPicker(props: PickerProps) {
  const { snapshot, disabled } = props;
  const model = parseStructure(snapshot.text);
  const [expanded, setExpanded] = useState(false);
  const [owner, setOwner] = useState(model?.owners[0] ?? '');
  const [kind, setKind] = useState<LayoutKey['kind']>('structure');
  if (!model || !owner) return null;
  return (
    <details
      className="flexo-views"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>Shared views</summary>
      {expanded && (
        <>
          <p>
            Arrange a view of this commit. Layouts are stored on this gateway,
            separately from the Flexo model.
          </p>
          {kind !== 'package' && (
            <label>
              Part definition
              <NativeSelect
                disabled={disabled}
                value={owner}
                onChange={(event) => setOwner(event.target.value)}
              >
                {model.owners.map((name) => (
                  <NativeSelectOption key={name} value={name}>
                    {name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
          )}
          <label>
            Diagram
            <NativeSelect
              disabled={disabled}
              value={kind}
              onChange={(event) => {
                const next = event.target.value;
                if (
                  next === 'structure' ||
                  next === 'overview' ||
                  next === 'package'
                )
                  setKind(next);
              }}
            >
              <NativeSelectOption value="structure">
                Interconnection
              </NativeSelectOption>
              <NativeSelectOption value="overview">
                Overview tree
              </NativeSelectOption>
              <NativeSelectOption value="package">
                Package overview
              </NativeSelectOption>
            </NativeSelect>
          </label>
          <ViewVersions
            key={owner + '-' + kind}
            {...props}
            owner={kind === 'package' ? model.packageName : owner}
            kind={kind}
          />
        </>
      )}
    </details>
  );
}

function ViewVersions({
  owner,
  kind,
  snapshot,
  disabled,
  onOpen,
}: PickerProps & Pick<LayoutKey, 'owner' | 'kind'>) {
  const [version, setVersion] = useState<number>();
  const [data, setData] = useState<LayoutRevision>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    exchangeLayout(snapshot, { owner, kind }, signal, version).then(
      (result) => {
        if (!signal.aborted) setData(result);
      },
      (reason: Error) => {
        if (!signal.aborted) setError(reason.message);
      },
    );
    return () => controller.abort();
  }, [snapshot, owner, kind, version]);
  function show(next: number) {
    setData(undefined);
    setVersion(next);
  }
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p role="status">Loading layout…</p>;
  return (
    <>
      <div className="flexo-view-versions">
        <span role="status">
          {data.version
            ? 'Layout ' + data.version + ' of ' + data.latest
            : 'Automatic layout'}
        </span>
        {data.latest > 1 && (
          <>
            <Button
              variant="outline"
              disabled={disabled || data.version <= 1}
              onClick={() => show(data.version - 1)}
            >
              Earlier
            </Button>
            <Button
              variant="outline"
              disabled={disabled || data.version >= data.latest}
              onClick={() => show(data.version + 1)}
            >
              Later
            </Button>
          </>
        )}
      </div>
      <Button
        variant="outline"
        disabled={disabled}
        onClick={() => onOpen({ snapshot, revision: data })}
      >
        Open shared view
      </Button>
      {snapshot.canHistory && !data.latest && (
        <RetainLayout
          revision={data}
          snapshot={snapshot}
          disabled={disabled}
          onOpen={onOpen}
        />
      )}
    </>
  );
}

type SaveProps = {
  shared: SharedView;
  state: WorkspaceState;
  positions: () => ViewPresentation['positions'] | undefined;
  onSaved: (revision: LayoutRevision) => void;
  onStage: StageLayout;
};

export function SaveLayout({
  shared,
  state,
  positions,
  onSaved,
  onStage,
}: SaveProps) {
  const { snapshot, revision } = shared;
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [preview, setPreview] = useState<ViewPresentation>();
  const request = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => () => request.current?.abort(), []);
  function prepare() {
    setConflict(false);
    setError('');
    setPreview(undefined);
    setOpen(true);
    try {
      setPreview(captureLayout(shared, state, positions()));
    } catch (reason) {
      setError((reason as Error).message);
    }
  }
  async function publish() {
    if (!preview || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    try {
      const current = captureLayout(shared, state, positions());
      if (JSON.stringify(preview) !== JSON.stringify(current))
        throw new Error('Review the current diagram again.');
      const result = await exchangeLayout(
        snapshot,
        revision,
        controller.signal,
        { base: revision.latest, presentation: preview },
      );
      if (!controller.signal.aborted) {
        onSaved(result);
        setOpen(false);
      }
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError((reason as Error).message);
        setConflict(reason instanceof LayoutConflict);
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }
  return (
    <>
      <Button
        ref={trigger}
        className="flexo-save-button"
        aria-label="Save layout"
        title="Save layout"
        variant="outline"
        disabled={state.busy}
        onClick={prepare}
      >
        <PanelsTopLeft aria-hidden="true" />
        <span className="button-label">Save layout</span>
      </Button>
      <Dialog
        open={open}
        title="Save layout"
        fallbackFocus={trigger}
        onClose={() => {
          if (!saving) setOpen(false);
        }}
      >
        <div className="flexo-rename">
          <strong>
            {snapshot.projectName} · {revision.owner} · {revision.kind}
          </strong>
          <p>
            Branch {snapshot.branchName} · commit {snapshot.commit.slice(0, 8)}
          </p>
          {preview && !error && (
            <>
              <p>
                Share {Object.keys(preview.positions).length} symbol positions
                on this gateway as layout {revision.latest + 1}. This leaves the
                Flexo model unchanged.
              </p>
              {revision.version !== revision.latest && (
                <p>
                  You opened layout {revision.version}. Layout {revision.latest}{' '}
                  will remain in the history.
                </p>
              )}
            </>
          )}
          {error && <p role="alert">{error}</p>}
          {conflict && preview && open && (
            <CompareMoves
              shared={shared}
              preview={preview}
              onStage={(latest, combined) => {
                const now = captureLayout(shared, state, positions());
                if (JSON.stringify(now) !== JSON.stringify(preview))
                  throw new Error();
                onStage(latest, combined);
                setOpen(false);
              }}
            />
          )}
          <div className="dialog-actions">
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              disabled={!preview || !!error || saving}
              onClick={() => void publish()}
            >
              {saving ? 'Saving layout…' : 'Confirm layout'}
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

function RetainLayout({
  snapshot,
  disabled,
  onOpen,
  revision,
}: PickerProps & Pick<SharedView, 'revision'>) {
  const [retained, setRetained] = useState<RetainedLayout>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function check() {
    if (pending.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setBusy(true);
    setMessage('');
    try {
      const result = await retainRecentLayout({ snapshot, revision }, signal);
      if (!signal.aborted) {
        setRetained(result);
        if (!result)
          setMessage('No compatible positions found in the last four changes.');
      }
    } catch {
      if (!signal.aborted)
        setMessage(
          'Could not verify an earlier layout. Reopen this branch or use automatic layout.',
        );
    } finally {
      pending.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }
  if (!retained)
    return (
      <>
        <Button
          variant="outline"
          disabled={disabled || busy}
          onClick={() => void check()}
        >
          {busy ? 'Checking earlier layouts…' : 'Check earlier model layouts'}
        </Button>
        {message && <p role="status">{message}</p>}
      </>
    );
  return (
    <>
      <p role="status">
        Reused {Object.keys(retained.presentation.positions).length} of{' '}
        {retained.total} positions from layout {retained.version} of{' '}
        {retained.from.slice(0, 8)}. Check the current model before saving.
      </p>
      <Button
        variant="outline"
        disabled={disabled}
        onClick={() =>
          onOpen({ snapshot, revision, retained: retained.presentation })
        }
      >
        Open with retained positions
      </Button>
    </>
  );
}
