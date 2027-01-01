import type { FlexoSnapshot } from './flexo-client';
import { validateHistory, type FlexoHistory } from './flexo-history';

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
