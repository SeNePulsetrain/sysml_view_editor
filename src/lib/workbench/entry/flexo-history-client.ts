import { loadFlexo, type FlexoSnapshot } from './flexo-client';
import {
  maxHistoryPages,
  validateHistory,
  type FlexoHistory,
} from './flexo-history';

export async function readHistory(
  snapshot: FlexoSnapshot,
  signal: AbortSignal,
  newer: readonly FlexoHistory[],
) {
  const { project, branch } = snapshot;
  const page = newer.length ? '?page=' + (newer.length + 1) : '';
  const response = await fetch(
    `/flexo-api/projects/${project}/branches/${branch}/history${page}`,
    {
      method: 'GET',
      mode: 'same-origin',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      headers: { 'X-Flexo-Client': 'editor' },
      signal,
    },
  );
  if (!response.ok) throw new Error();
  return validateHistory(await response.json(), snapshot, newer);
}

export async function inspectUpdates(base: FlexoSnapshot, signal: AbortSignal) {
  const branch = await loadFlexo(
    {
      project: { id: base.project, name: base.projectName },
      branch: { id: base.branch, name: base.branchName },
    },
    signal,
  );
  const latest = branch.snapshot;
  if (!latest) throw new Error();
  return historySince(base, latest, signal);
}

export async function historySince(
  base: FlexoSnapshot,
  latest: FlexoSnapshot,
  signal: AbortSignal,
) {
  if (
    !base.canHistory ||
    !latest.canHistory ||
    base.project !== latest.project ||
    base.branch !== latest.branch
  )
    throw new Error();
  const newer: FlexoHistory[] = [];
  // A branch can advance even when its text returns to the same value.
  // Show only a verified chain back to this exact local comparison base.
  while (newer.length < maxHistoryPages) {
    signal.throwIfAborted();
    const page = await readHistory(latest, signal, newer);
    if (latest.commit === base.commit) {
      if (latest.text !== base.text) throw new Error();
      return { stage: 'ready' as const, history: page, newer, checked: true };
    }
    const last = page.changes.findIndex(
      (change) => change.parent === base.commit,
    );
    if (last !== -1) {
      if (page.changes[last]!.before !== base.text) throw new Error();
      const tail = {
        ...page,
        more: false,
        changes: page.changes.slice(0, last + 1),
      };
      return { stage: 'updates' as const, pages: [...newer, tail] };
    }
    if (!page.more) break;
    newer.push(page);
  }
  throw new Error();
}
