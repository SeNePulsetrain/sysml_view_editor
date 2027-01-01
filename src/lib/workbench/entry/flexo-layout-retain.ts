import { sourceDigest } from '$lib/workspace/project';
import type { ViewPresentation } from '$lib/workspace/views';
import { createBrowserSession } from '../shell/session';
import { validateHistory, type HistoryChange } from './flexo-history';
import {
  layoutPath,
  sharedProject,
  type SharedView,
} from './flexo-layout-client';
import { checkedLayout, layoutDefinition } from './shared-view';

export type RetainedLayout = {
  from: string;
  version: number;
  total: number;
  presentation: ViewPresentation;
};

async function locate(view: SharedView, signal: AbortSignal) {
  const { snapshot, revision } = view;
  if (!snapshot.canShareViews || !snapshot.canHistory || revision.latest)
    throw new Error();
  const response = await fetch(layoutPath(revision) + '/prior', {
    signal,
    headers: { 'X-Flexo-Client': 'editor' },
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
  });
  if (!response.ok) throw new Error();
  const { history, revision: saved } = await response.json();
  const { changes } = validateHistory(history, snapshot);
  if (saved === null) return;
  const index = changes.findIndex((change) => change.parent === saved.commit);
  if (index < 0) throw new Error();
  const first = changes[index]!;
  const key = { ...revision, commit: first.parent };
  const { documents } = layoutDefinition(first.before, key);
  const old = checkedLayout(saved, key, await sourceDigest(documents));
  if (!old.presentation || old.version !== old.latest) throw new Error();
  const previous = {
    snapshot: { ...snapshot, text: first.before, commit: first.parent },
    revision: old,
  };
  return { previous, steps: changes.slice(0, index + 1).reverse() };
}

async function replay(
  view: SharedView,
  steps: HistoryChange[],
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const { workspace } = createBrowserSession();
  const cancel = () => workspace.dispose();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await workspace.open(sharedProject(view));
    const { view: id } = layoutDefinition(view.snapshot.text, view.revision);
    // Use normal source reconciliation on each verified transition. Symbol
    // numbers can be reused by an unrelated declaration after a model edit.
    for (const step of steps) {
      signal.throwIfAborted();
      workspace.updateDraft('generated.sysml', step.after);
      await workspace.apply();
    }
    const { model, project } = workspace.snapshot();
    const presentation = project?.presentations[id];
    if (
      !model ||
      !presentation ||
      presentation.modelHash !== model.modelHash ||
      presentation.sourceHash !== model.sourceHash ||
      !Object.keys(presentation.positions).length
    )
      return;
    return presentation;
  } finally {
    signal.removeEventListener('abort', cancel);
    workspace.dispose();
  }
}

export async function retainRecentLayout(
  view: SharedView,
  signal: AbortSignal,
): Promise<RetainedLayout | undefined> {
  const found = await locate(view, signal);
  if (!found) return;
  const { previous, steps } = found;
  const presentation = await replay(previous, steps, signal);
  if (!presentation) return;
  return {
    from: previous.snapshot.commit,
    version: previous.revision.version,
    total: Object.keys(previous.revision.presentation!.positions).length,
    presentation,
  };
}
