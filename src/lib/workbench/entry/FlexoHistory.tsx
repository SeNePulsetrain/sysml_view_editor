import { inspectUpdates, readHistory } from './flexo-history-client';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { History } from 'lucide-react';
import { Button } from '$lib/ui/primitives/button';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
  DialogDescription,
} from '$lib/ui/primitives/dialog';
import { loadFlexo, type FlexoSnapshot } from './flexo-client';
import { structureChange } from './drawing-source';
import type { DrawingControls, DrawingDraft } from './flexo-save-client';
import {
  maxHistoryPages,
  type FlexoHistory,
  type HistoryChange,
} from './flexo-history';
import { FlexoSourceDownload, flexoLabEnabled } from './FlexoSourceDownload';
import { HistoryDiagrams } from './HistoryDiagrams';
import { SourcePane } from './FlexoComparison';
import { sourceDifference } from './flexo-difference';
import './FlexoHistory.css';

type Props = {
  drawing: DrawingControls;
  busy: boolean;
  onRevert: (draft: DrawingDraft) => void;
};

async function currentDraft(
  snapshot: FlexoSnapshot,
  text: string,
  signal: AbortSignal,
) {
  const current = await loadFlexo(
    {
      project: { id: snapshot.project, name: snapshot.projectName },
      branch: { id: snapshot.branch, name: snapshot.branchName },
    },
    signal,
  );
  const edit = structureChange(snapshot.text, text);
  if (
    !edit ||
    !current.snapshot?.canHistory ||
    current.snapshot.commit !== snapshot.commit ||
    current.snapshot.text !== snapshot.text
  )
    throw new Error();
  // A checkpoint can acquire a pending save even while the head is unchanged.
  await readHistory(snapshot, signal, []);
  return { snapshot, edit };
}

function summary(change: HistoryChange) {
  const { kind, owner, oldName, newName, oldType, newType } = change;
  const name = owner + '.' + newName;
  if (kind === 'rename') return owner + '.' + oldName + ' → ' + newName;
  if (kind === 'definition') return 'Added definition ' + newName;
  if (oldType === null) return 'Added ' + name + ' · ' + newType;
  return name + ' · ' + oldType + ' → ' + newType;
}

// The complete differing lines give context. For value changes, renames
// and retypes, mark just the edited token inside the canonical declaration.
function historyRange(
  item: HistoryChange,
  start: number,
  lines: string,
  before: boolean,
) {
  const range = { start, length: lines.length };
  if (!item.oldName) return range;
  const name = before ? item.oldName : item.newName;
  const field =
    item.kind === 'rename' ? name : before ? item.oldType : item.newType;
  if (!field) return range;
  const offset =
    item.kind === 'rename'
      ? lines.indexOf(' ' + field + ' : ') + 1
      : lines.lastIndexOf(field + ';');
  if (offset <= 0) return range;
  return { ...range, field: { start: start + offset, length: field.length } };
}

function SourceCopies({ item, busy }: { item: HistoryChange; busy: boolean }) {
  const hint = useId();
  return (
    <details className="flexo-history-files">
      <summary>Download a full .sysml copy</summary>
      <p id={hint}>
        Each file contains the entire saved source at that commit. Your current
        project, draft and layout stay unchanged. For a separate synthetic
        project, use Import to Flexo with a new alias.
      </p>
      <div>
        <FlexoSourceDownload
          side="before"
          version={{ text: item.before, commit: item.parent }}
          busy={busy}
          hint={hint}
        />
        <FlexoSourceDownload
          side="after"
          version={{ text: item.after, commit: item.commit }}
          busy={busy}
          hint={hint}
        />
      </div>
    </details>
  );
}

function Difference({ item, busy }: { item: HistoryChange; busy: boolean }) {
  const [full, setFull] = useState(false);
  const [diagrams, showDiagrams] = useState(false);
  const delta = sourceDifference(item.before, item.after);
  return (
    <>
      <div className="flexo-source-pair">
        <SourcePane
          title="Before"
          commit={item.parent}
          text={item.before}
          range={delta && historyRange(item, delta.start, delta.local, true)}
          full={full}
        />
        <SourcePane
          title="After"
          commit={item.commit}
          text={item.after}
          range={delta && historyRange(item, delta.start, delta.remote, false)}
          full={full}
        />
      </div>
      <div className="flexo-compare-controls">
        <Button variant="outline" onClick={() => setFull(!full)}>
          {full ? 'Show differing range' : 'Show full source'}
        </Button>
        <Button
          variant="outline"
          aria-expanded={diagrams}
          onClick={() => showDiagrams(!diagrams)}
        >
          {diagrams ? 'Hide diagrams' : 'Compare diagrams'}
        </Button>
        {item.created && (
          <time dateTime={item.created}>
            {item.created.slice(0, 19).replace('T', ' ')} UTC
          </time>
        )}
      </div>
      {diagrams && <HistoryDiagrams item={item} />}
      {flexoLabEnabled() && <SourceCopies item={item} busy={busy} />}
      <details>
        <summary>Commit and element IDs</summary>
        <dl className="flexo-rename-details">
          <dt>Before</dt>
          <dd>{item.parent}</dd>
          <dt>After</dt>
          <dd>{item.commit}</dd>
          <dt>Element</dt>
          <dd>{item.element}</dd>
        </dl>
      </details>
    </>
  );
}

function explanation(item: HistoryChange) {
  if (item.revertText)
    return 'A reversal prepares a local draft on the current version. Apply the source and review a new save to publish it.';
  return item.oldName === null
    ? 'This commit added a declaration. Removing declarations is not supported.'
    : 'A later edit or an unverifiable change prevents a safe reversal.';
}

function Changes({
  updates,
  history,
  newer,
  navigate,
  unavailable,
  preparing,
  prepare,
}: {
  updates?: boolean;
  history: FlexoHistory;
  newer: readonly FlexoHistory[];
  navigate: (newer: readonly FlexoHistory[]) => void;
  unavailable?: string;
  preparing: boolean;
  prepare?: (text: string) => void;
}) {
  const [index, select] = useState(0);
  const item = history.changes[index];
  if (!item) return <p role="status">No changes since import.</p>;
  const { revertText } = item;
  return (
    <>
      {newer.length > 0 || history.more ? (
        <nav className="flexo-compare-controls" aria-label="History pages">
          <Button
            variant="outline"
            disabled={preparing || !newer.length}
            onClick={() => navigate(newer.slice(0, -1))}
          >
            Newer changes
          </Button>
          <span role="status">
            Page {newer.length + 1} ·{' '}
            {history.more
              ? newer.length + 1 === maxHistoryPages
                ? 'History limit reached'
                : 'Newest first'
              : updates
                ? 'Reached local base'
                : 'Reached import'}
          </span>
          <Button
            variant="outline"
            disabled={
              preparing || !history.more || newer.length + 1 === maxHistoryPages
            }
            onClick={() => navigate([...newer, history])}
          >
            Older changes
          </Button>
        </nav>
      ) : (
        <p>
          {updates
            ? 'Changes since your local base, newest first.'
            : 'Changes since import, newest first.'}
        </p>
      )}
      <ol aria-label="Recent changes">
        {history.changes.map((change, i) => (
          <li key={change.commit}>
            <button
              type="button"
              aria-pressed={i === index}
              disabled={preparing}
              onClick={() => select(i)}
            >
              <code>{change.commit.slice(0, 8)}</code>
              <span>{summary(change)}</span>
            </button>
          </li>
        ))}
      </ol>
      <Difference key={item.commit} item={item} busy={preparing} />
      {!updates && (
        <div className="flexo-history-revert">
          <p role="status">
            {preparing
              ? 'Checking the current branch…'
              : (unavailable ?? explanation(item))}
          </p>
          <Button
            disabled={preparing || !!unavailable || !revertText}
            onClick={() => {
              if (revertText) prepare?.(revertText);
            }}
          >
            Prepare reversal
          </Button>
        </div>
      )}
    </>
  );
}
function Updates({ pages }: { pages: readonly FlexoHistory[] }) {
  const [index, show] = useState(0);
  const count = pages.reduce((total, page) => total + page.changes.length, 0);
  return (
    <>
      <p role="status">
        {count} newer {count === 1 ? 'change' : 'changes'} at{' '}
        {pages[0]!.commit.slice(0, 8)}. Read only. Your workspace and its base
        are unchanged.
      </p>
      <Changes
        key={index}
        updates
        history={pages[index]!}
        newer={pages.slice(0, index)}
        navigate={(next) => show(next.length)}
        preparing={false}
      />
    </>
  );
}

type State =
  | { stage: 'updates'; pages: readonly FlexoHistory[] }
  | { stage: 'closed' | 'loading' | 'error' }
  | {
      stage: 'ready' | 'checking';
      checked?: boolean;
      history: FlexoHistory;
      newer: readonly FlexoHistory[];
    };

export function FlexoHistoryButton({ drawing, busy, onRevert }: Props) {
  const { snapshot } = drawing;
  const [state, setState] = useState<State>({ stage: 'closed' });
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  function close() {
    pending.current?.abort();
    pending.current = null;
    setState({ stage: 'closed' });
  }

  async function run(
    action:
      'updates' | { draft: string } | { newer: readonly FlexoHistory[] } = {
      newer: [],
    },
  ) {
    if (busy || pending.current) return;
    const ctrl = new AbortController();
    pending.current = ctrl;
    const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(125_000)]);
    try {
      if (action === 'updates') {
        setState({ stage: 'loading' });
        const result = await inspectUpdates(snapshot, signal);
        signal.throwIfAborted();
        setState(result);
      } else if ('draft' in action) {
        if (state.stage !== 'ready' || drawing.unavailable) return;
        setState({ ...state, stage: 'checking' });
        const draft = await currentDraft(snapshot, action.draft, signal);
        signal.throwIfAborted();
        onRevert(draft);
        close();
      } else {
        setState({ stage: 'loading' });
        const { newer } = action;
        const history = await readHistory(snapshot, signal, newer);
        signal.throwIfAborted();
        setState({ stage: 'ready', history, newer });
      }
    } catch {
      if (!ctrl.signal.aborted) setState({ stage: 'error' });
    } finally {
      if (pending.current === ctrl) pending.current = null;
    }
  }
  return (
    <Dialog
      open={state.stage !== 'closed'}
      onOpenChange={(open) => (open ? void run() : close())}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          title="Version history"
          aria-label="Version history"
          disabled={busy}
          className="flexo-history-button"
        >
          <History aria-hidden="true" />
          <span className="button-label">History</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="app-dialog">
        <DialogTitle>Version history</DialogTitle>
        <DialogDescription>
          {snapshot.projectName} · {snapshot.branchName} · Local base{' '}
          {snapshot.commit.slice(0, 8)}
        </DialogDescription>
        <div className="flexo-history">
          {state.stage === 'loading' && (
            <p role="status">Verifying changes with Flexo…</p>
          )}
          {state.stage === 'error' && (
            <p role="alert">
              Could not verify history for this version. Check for updates if
              another editor saved changes. If verification still fails,
              download your local project before reopening the branch.
            </p>
          )}
          {state.stage === 'updates' && <Updates pages={state.pages} />}
          {state.stage === 'ready' && state.checked && (
            <p role="status">No newer changes at the last check.</p>
          )}
          {'history' in state && (
            <Changes
              history={state.history}
              newer={state.newer}
              navigate={(newer) => void run({ newer })}
              unavailable={drawing.unavailable}
              preparing={busy || state.stage === 'checking'}
              prepare={(text) => void run({ draft: text })}
            />
          )}
          <div className="dialog-actions">
            {state.stage !== 'loading' && state.stage !== 'checking' && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void run('updates')}
              >
                Check for updates
              </Button>
            )}
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
            {state.stage === 'error' && (
              <Button disabled={busy} onClick={() => void run()}>
                Retry
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
