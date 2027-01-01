import { useLayoutEffect, useRef, useState } from 'react';
import { CloudUpload } from 'lucide-react';
import { Button } from '$lib/ui/primitives/button';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
  DialogDescription,
} from '$lib/ui/primitives/dialog';
import type { ProjectBundle } from '$lib/workspace/persistence';
import type { FlexoSnapshot } from './flexo-client';
import {
  commitChange,
  matchesReview,
  FlexoBlockedError,
  FlexoConflictError,
  prepareReview,
  type ChangeKind,
  type FlexoReview,
} from './flexo-save-client';
import { FlexoComparison } from './FlexoComparison';
import './FlexoSave.css';

type Props = {
  snapshot: FlexoSnapshot;
  project: ProjectBundle;
  busy: boolean;
  onSaved: (commit: string, text: string) => void;
  blocked: boolean;
  onBlocked: () => void;
};
type State =
  | { stage: 'closed' }
  | { stage: 'loading'; kind: ChangeKind }
  | { stage: 'review' | 'saving'; review: FlexoReview }
  | { stage: 'error'; message: string; kind: ChangeKind; conflict: boolean };

function failure(error: unknown, kind: ChangeKind): State {
  return {
    stage: 'error',
    conflict: error instanceof FlexoConflictError,
    kind,
    message:
      error instanceof Error
        ? error.message
        : 'Could not verify the Flexo change.',
  };
}

function useSave({
  snapshot,
  project,
  busy,
  blocked,
  onSaved,
  onBlocked,
}: Props) {
  const [state, setState] = useState<State>({ stage: 'closed' });
  const request = useRef<AbortController | null>(null);
  const pendingCommit = useRef<null | (() => void)>(null);
  useLayoutEffect(
    () => () => {
      request.current?.abort();
      // Leaving the workbench can interrupt the receipt after a server write.
      pendingCommit.current?.();
    },
    [],
  );
  function fail(error: unknown, kind: ChangeKind) {
    if (error instanceof FlexoBlockedError) onBlocked();
    setState(failure(error, kind));
  }

  async function toggle(open: boolean) {
    if (pendingCommit.current) return;
    request.current?.abort();
    if (!open || busy || blocked) {
      setState({ stage: 'closed' });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    let kind: ChangeKind = 'rename';
    try {
      const review = prepareReview(snapshot, project, controller.signal);
      kind = review.kind;
      setState({ stage: 'loading', kind });
      const result = await review.response;
      if (!controller.signal.aborted)
        setState({ stage: 'review', review: result });
    } catch (error) {
      if (!controller.signal.aborted) fail(error, kind);
    }
  }

  async function confirm() {
    const signal = request.current?.signal;
    if (
      state.stage !== 'review' ||
      busy ||
      blocked ||
      pendingCommit.current ||
      !signal ||
      signal.aborted
    )
      return;
    pendingCommit.current = onBlocked;
    let commit: string;
    try {
      if (!matchesReview(project, state.review))
        throw new Error(
          'Your local change no longer matches the review. Nothing was saved.',
        );
      setState({ stage: 'saving', review: state.review });
      commit = await commitChange(state.review, signal);
    } catch (error) {
      if (!signal.aborted) fail(error, state.review.kind);
      return;
    } finally {
      pendingCommit.current = null;
    }
    if (!signal.aborted) {
      setState({ stage: 'closed' });
      onSaved(commit, state.review.text);
    }
  }
  return { state, toggle, confirm };
}

function reviewFields({
  kind,
  oldName,
  newName,
  oldType,
  newType,
}: FlexoReview) {
  switch (kind) {
    case 'definition':
      return { title: 'New definition', next: newName };
    case 'attribute':
      return {
        title: 'New attribute',
        next: newName,
        detail: 'Value',
        value: newType,
      };
    case 'value':
      return {
        previous: oldType,
        next: newType,
        detail: 'Attribute',
        value: newName,
      };
    case 'addition':
      return {
        title: 'New part',
        next: newName,
        detail: 'Part type',
        value: newType,
      };
    case 'rename':
      return {
        previous: oldName,
        next: newName,
        detail: 'Part type',
        value: newType,
      };
    case 'retype':
      return {
        previous: oldType,
        next: newType,
        detail: 'Part',
        value: newName,
      };
  }
}

function ReviewDetails({
  snapshot,
  review,
}: {
  snapshot: FlexoSnapshot;
  review: FlexoReview;
}) {
  const fields = reviewFields(review);
  return (
    <>
      <div className="flexo-rename-change" role="status">
        {fields.title ? (
          <span>{fields.title}</span>
        ) : (
          <>
            <code>{fields.previous}</code>
            <span>→</span>
          </>
        )}
        <code>{fields.next}</code>
      </div>
      <dl className="flexo-rename-details">
        <dt>Owner</dt>
        <dd>
          <code>{review.owner}</code>
        </dd>
        {fields.detail && (
          <>
            <dt>{fields.detail}</dt>
            <dd>
              <code>{fields.value}</code>
            </dd>
          </>
        )}
        <dt>Project</dt>
        <dd>{snapshot.projectName}</dd>
        <dt>Branch</dt>
        <dd>{snapshot.branchName}</dd>
        <dt>Base commit</dt>
        <dd>
          <code>{review.commit}</code>
        </dd>
        <dt>Element</dt>
        <dd>
          <code>{review.element}</code>
        </dd>
      </dl>
    </>
  );
}

const confirmLabel = {
  definition: 'Confirm definition',
  attribute: 'Confirm attribute',
  value: 'Confirm value change',
  addition: 'Confirm addition',
  rename: 'Confirm rename',
  retype: 'Confirm type change',
};

function SaveDialog(props: Props) {
  const { state, toggle, confirm } = useSave(props);
  const saving = state.stage === 'saving';
  const kind =
    'review' in state
      ? state.review.kind
      : state.stage === 'closed'
        ? 'rename'
        : state.kind;
  const changed =
    state.stage === 'review' && !matchesReview(props.project, state.review);
  return (
    <Dialog open={state.stage !== 'closed'} onOpenChange={toggle}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          aria-label="Save to Flexo"
          title={
            props.blocked
              ? 'Reopen the Flexo branch to save again'
              : 'Save to Flexo'
          }
          className="flexo-save-button"
          disabled={props.busy || props.blocked}
        >
          <CloudUpload aria-hidden="true" />
          <span className="button-label">Save to Flexo</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="app-dialog" showCloseButton={!saving}>
        <DialogTitle>Save to Flexo</DialogTitle>
        <div className="flexo-rename">
          <DialogDescription>
            Save one change to Flexo at a time. Use Download project to keep
            your local source, drafts and diagram positions.
          </DialogDescription>
          {state.stage === 'loading' && (
            <p role="status">Checking the change with Flexo…</p>
          )}
          {changed && (
            <div className="entry-error" role="alert">
              Your source has changed. Close this dialog and review the current
              change.
            </div>
          )}
          {!changed && 'review' in state && (
            <ReviewDetails snapshot={props.snapshot} review={state.review} />
          )}
          {state.stage === 'error' && (
            <div className="entry-error" role="alert">
              {state.message}
            </div>
          )}
          {state.stage === 'error' &&
            state.conflict &&
            props.project.drafts[0] && (
              <FlexoComparison
                base={props.snapshot}
                local={props.project.drafts[0].text}
              />
            )}
          {saving && (
            <p role="status">Saving the change. Keep this window open…</p>
          )}
          <div className="dialog-actions">
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => toggle(false)}
            >
              Cancel
            </Button>
            <Button
              disabled={
                state.stage !== 'review' ||
                props.busy ||
                props.blocked ||
                changed
              }
              onClick={() => void confirm()}
            >
              {confirmLabel[kind]}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function FlexoSave(props: Props) {
  const { project, branch, commit } = props.snapshot;
  return <SaveDialog key={`${project}:${branch}:${commit}`} {...props} />;
}
