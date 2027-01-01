import type { ProjectBundle } from '$lib/workspace/persistence';
import { sameSources, sourceDigest } from '$lib/workspace/project';
import type { ViewPresentation } from '$lib/workspace/views';
import type { WorkspaceState } from '$lib/workspace/createWorkspace';
import type { FlexoSnapshot } from './flexo-client';
import {
  checkedLayout,
  layoutDefinition,
  type LayoutKey,
  type LayoutRevision,
} from './shared-view';

export type SharedView = {
  snapshot: FlexoSnapshot;
  revision: LayoutRevision;
  retained?: ViewPresentation;
};
export class LayoutConflict extends Error {}

type Update = { base: number; presentation: ViewPresentation };

export function layoutPath({
  project,
  branch,
  commit,
  owner,
  kind,
}: LayoutKey) {
  return `/flexo-api/projects/${project}/branches/${branch}/views/${commit}/${owner}/${kind}`;
}

export async function exchangeLayout(
  snapshot: FlexoSnapshot,
  choice: Pick<LayoutKey, 'owner' | 'kind'>,
  signal: AbortSignal,
  request?: number | Update,
) {
  const { project, branch, commit, text } = snapshot;
  const { owner, kind } = choice;
  if (!snapshot.canShareViews) throw new Error('Shared views are unavailable.');
  const key = { project, branch, commit, owner, kind };
  const { documents } = layoutDefinition(text, key);
  const sourceHash = await sourceDigest(documents);
  const path = layoutPath(key);
  const writing = typeof request === 'object';
  const url = typeof request === 'number' ? path + '/' + request : path;
  const failed = writing
    ? 'Could not verify the layout save. Reopen Shared views before trying again.'
    : 'Could not load this layout. Your current project is unchanged.';
  const response = await fetch(url, {
    method: writing ? 'POST' : 'GET',
    headers: {
      'X-Flexo-Client': 'editor',
      ...(writing ? { 'Content-Type': 'application/json' } : {}),
    },
    signal,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    body: writing ? JSON.stringify(request) : undefined,
  }).catch(() => {
    throw new Error(failed);
  });
  if (response.status === 409)
    throw new LayoutConflict(
      'The saved layout or model may have changed. Download your project and reopen Shared views.',
    );
  if (!response.ok) throw new Error(failed);
  try {
    const result = checkedLayout(await response.json(), key, sourceHash);
    if (
      result.version !== (typeof request === 'number' ? request : result.latest)
    )
      throw new Error();
    if (
      writing &&
      (result.version !== request.base + 1 ||
        JSON.stringify(result.presentation) !==
          JSON.stringify(request.presentation))
    )
      throw new Error();
    return result;
  } catch {
    throw new Error(failed);
  }
}

export function sharedProject(shared: SharedView): ProjectBundle {
  const { revision, snapshot } = shared;
  const layout = revision.presentation ?? shared.retained;
  const { view, documents } = layoutDefinition(snapshot.text, revision);
  return {
    format: 'sysmlv2-view-project',
    version: 1,
    name: snapshot.projectName.trim().slice(0, 120) || snapshot.project,
    documents,
    drafts: documents,
    presentations: layout ? { [view]: layout } : {},
  };
}

export function captureLayout(
  shared: SharedView,
  state: WorkspaceState,
  positions: ViewPresentation['positions'] | undefined,
): ViewPresentation {
  const { view, documents } = layoutDefinition(
    shared.snapshot.text,
    shared.revision,
  );
  const { project, model } = state;
  if (
    !project ||
    !model ||
    state.unapplied ||
    !sameSources(project.documents, documents) ||
    !sameSources(project.drafts, documents)
  )
    throw new Error(
      'Only positions can be shared. Download your project to keep changed source or drafts.',
    );
  const current = state.view;
  if (
    state.busy ||
    !current ||
    current.view !== view ||
    current.modelHash !== model.modelHash ||
    current.status !== 'complete' ||
    current.renderStatus !== 'available' ||
    !current.artifact ||
    !positions ||
    !current.artifact.nodes.length ||
    current.artifact.nodes.length !== Object.keys(positions).length ||
    current.artifact.nodes.some((node) => !Object.hasOwn(positions, node.id))
  )
    throw new Error(
      'Open the shared diagram and wait until it has finished arranging.',
    );
  if (
    shared.revision.presentation &&
    model.modelHash !== shared.revision.presentation.modelHash
  )
    throw new Error(
      'The saved layout is from another model. Keep a local copy.',
    );
  return {
    sourceHash: model.sourceHash,
    modelHash: model.modelHash,
    positions,
  };
}
