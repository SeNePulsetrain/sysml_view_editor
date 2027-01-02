import { checkImpactDetails } from '$lib/workspace/project/proposal-impact';
import Type from 'typebox';
import { Equal } from 'typebox/value';
import { validator } from '$lib/contracts/validation';
import { flexoCredentials, type FlexoSnapshot } from './flexo-client';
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
        credentials: flexoCredentials(),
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

export type LibraryReport = Awaited<ReturnType<typeof previewLibrary>>;

const uuid = Type.String({
  pattern: '^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$',
});
const closed = { additionalProperties: false };
const readReview = validator(
  Type.Object(
    {
      ticket: uuid,
      identity: Type.Optional(
        Type.Object(
          {
            author: Type.String({ pattern: '^[a-z][a-z0-9_-]{0,47}$' }),
            proposal: uuid,
          },
          closed,
        ),
      ),
      usage: uuid,
      report: Type.Unknown(),
      details: Type.Optional(Type.Unknown()),
    },
    closed,
  ),
  'Invalid library review',
);
const readReceipt = validator(
  Type.Object(
    {
      project: uuid,
      branch: uuid,
      base: uuid,
      library: uuid,
      from: uuid,
      to: uuid,
      usage: uuid,
      commit: uuid,
    },
    closed,
  ),
  'Invalid library update',
);

export function libraryReviewState(
  snapshot: FlexoSnapshot,
  report: LibraryReport,
) {
  const { current, candidate, preview } = report;
  const pins = snapshot.sources?.revisions;
  if (
    !snapshot.canRepin ||
    !current.clean ||
    !candidate.clean ||
    !snapshot.directLibraries?.includes(preview.from.project) ||
    pins?.length !== current.revisions.length
  )
    return 'unavailable';
  const matches = (
    pin: (typeof pins)[number],
    revisions: typeof current.revisions,
  ) =>
    revisions.some((r) => r.project === pin.project && r.commit === pin.commit);
  if (!pins.every((pin) => matches(pin, current.revisions)))
    return 'unavailable';
  if (
    pins.length !== candidate.revisions.length ||
    pins.some(
      (pin) =>
        pin.project !== preview.from.project &&
        !matches(pin, candidate.revisions),
    )
  )
    return 'multiple';
  return 'ready';
}

class LibraryRefusal extends Error {}

export function libraryProblem(error: unknown, confirming: boolean) {
  if (error instanceof LibraryRefusal) return error.message;
  return confirming
    ? 'The library update outcome is unknown. Do not retry. Check the Flexo branch history and reload the branch.'
    : 'Could not verify the library review. Reload the branch and compare again.';
}

export const expiredReview =
  'The review or branch is out of date. Reload the branch and compare again.';

async function post(
  operation: 'review' | 'confirm' | 'cancel' | 'status',
  body: Record<string, string>,
  signal: AbortSignal,
) {
  const response = await fetch('/flexo-api/library/' + operation, {
    method: 'POST',
    mode: 'same-origin',
    credentials: flexoCredentials(),
    cache: 'no-store',
    redirect: 'error',
    headers: { 'X-Flexo-Client': 'editor', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(
        { review: 180_000, confirm: 310_000, cancel: 30_000, status: 30_000 }[
          operation
        ],
      ),
    ]),
  });
  if (response.status === 409) throw new LibraryRefusal(expiredReview);
  if (response.status === 422)
    throw new LibraryRefusal(
      'Flexo rejected the library update. Reload the branch and check both commits.',
    );
  if (response.status !== 200) throw new Error();
  const data: unknown = await response.json();
  signal.throwIfAborted();
  return data;
}

export type LibraryReview = Awaited<ReturnType<typeof reviewLibrary>>;

export async function reviewLibrary(
  snapshot: FlexoSnapshot,
  report: LibraryReport,
  signal: AbortSignal,
) {
  if (libraryReviewState(snapshot, report) !== 'ready') throw new Error();
  const { project, branch, commit: base } = snapshot;
  const {
    from: { project: library, commit: from },
    to: { commit: to },
  } = report.preview;
  const target = { project, branch, base, library, from, to };
  const review = readReview(await post('review', target, signal));
  if (
    flexoCredentials() === 'same-origin' &&
    (!review.identity || !review.details)
  )
    throw new Error();
  const checked = readUsageReport(review.report, [
    project,
    branch,
    base,
    library,
    from,
    to,
  ]);
  if (!Equal(checked, report)) throw new Error();
  return {
    snapshot,
    target,
    ticket: review.ticket,
    identity: review.identity,
    details:
      review.details === undefined
        ? undefined
        : checkImpactDetails(review.details),
    usage: review.usage,
    expires: Date.now() + 5 * 60_000,
  };
}

export async function cancelLibraryReview(
  { target, ticket }: LibraryReview,
  signal: AbortSignal,
) {
  const receipt = await post('cancel', { ...target, ticket }, signal);
  if (!Equal(receipt, { cancelled: true })) throw new Error();
}

export async function confirmLibrary(
  review: LibraryReview,
  signal: AbortSignal,
) {
  const { target, ticket, usage } = review;
  if (Date.now() >= review.expires) throw new LibraryRefusal(expiredReview);
  const request = { ...target, ticket };
  let result: unknown;
  try {
    result = await post('confirm', request, signal);
  } catch (error) {
    if (
      signal.aborted ||
      !(
        error instanceof TypeError ||
        error instanceof SyntaxError ||
        (error instanceof DOMException && error.name === 'TimeoutError')
      )
    )
      throw error;
    // Never replay the confirmation. Ask for the receipt of this ticket only.
    try {
      result = await post('status', request, signal);
    } catch {
      throw new Error('Cannot recover the receipt.');
    }
  }
  const { commit, ...receipt } = readReceipt(result);
  if (
    !Equal(receipt, { ...target, usage }) ||
    commit.toLowerCase() === target.base.toLowerCase()
  )
    throw new Error();
  return commit;
}
