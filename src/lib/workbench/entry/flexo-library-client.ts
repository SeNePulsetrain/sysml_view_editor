import type { FlexoSnapshot } from './flexo-client';
import { readUsageReport } from '$lib/workspace/project/usage-report';
import { readProjectRevision } from '$lib/workspace/project/project-usage';

export async function previewLibrary(
  snapshot: FlexoSnapshot,
  library: string,
  candidate: string,
  signal: AbortSignal,
) {
  const { project, branch, commit } = snapshot;
  const current = snapshot.sources?.revisions.find(
    (pin) => pin.project === library,
  );
  if (!current || !snapshot.directLibraries?.includes(library))
    throw new Error('Choose a direct library.');
  let to: string;
  try {
    to = readProjectRevision({
      project: library,
      commit: candidate.trim(),
    }).commit;
  } catch {
    throw new Error('Enter a library commit UUID.');
  }
  if (to === current.commit)
    throw new Error('Choose a different library commit.');
  const request = [project, branch, commit, library, current.commit, to];
  try {
    const reply = await fetch(
      '/flexo-api/projects/' +
        project +
        '/branches/' +
        branch +
        '/usage/' +
        request.slice(2).join('/'),
      {
        headers: { 'X-Flexo-Client': 'editor' },
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal,
      },
    );
    if (!reply.ok) throw new Error();
    const report = readUsageReport(await reply.json(), request);
    signal.throwIfAborted();
    if (!('candidate' in report)) throw new Error();
    return report;
  } catch {
    throw new Error(
      'Cannot verify this version. Check access and reopen the project before trying again.',
    );
  }
}
