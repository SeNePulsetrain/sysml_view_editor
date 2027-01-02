import Type from 'typebox';
import { validator } from '$lib/contracts/validation';
import { checkImpact } from '$lib/workspace/project/proposal-impact';
import { flexoCredentials, type FlexoSnapshot } from './flexo-client';

const uuid = Type.String({
  pattern: '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$',
  maxLength: 36,
});
const closed = { additionalProperties: false };
const proposal = Type.Object(
  {
    id: uuid,
    author: Type.Optional(Type.String({ pattern: '^[a-z][a-z0-9_-]{0,47}$' })),
    library: uuid,
    from: uuid,
    to: uuid,
    impact: Type.Optional(Type.Unknown()),
  },
  closed,
);
const readProposals = validator(
  Type.Object(
    {
      project: uuid,
      branch: uuid,
      base: uuid,
      proposals: Type.Array(proposal, { maxItems: 16 }),
    },
    closed,
  ),
  'Invalid library proposals',
);

type Proposal = ReturnType<typeof readProposals>['proposals'][number];
export type Proposals = readonly (Omit<Proposal, 'impact'> & {
  impact?: ReturnType<typeof checkImpact>;
})[];

function matchesDirectPin(
  snapshot: FlexoSnapshot,
  { library, from, to }: Proposal,
) {
  return (
    from !== to &&
    snapshot.directLibraries?.includes(library) &&
    snapshot.sources?.revisions.some(
      (pin) => pin.project === library && pin.commit === from,
    )
  );
}

export async function loadProposals(
  snapshot: FlexoSnapshot,
  signal: AbortSignal,
): Promise<Proposals | 'stale'> {
  if (!snapshot.canRepin) throw new Error();
  const response = await fetch('/flexo-api/library/proposals', {
    method: 'GET',
    mode: 'same-origin',
    headers: { 'X-Flexo-Client': 'editor' },
    credentials: flexoCredentials(),
    cache: 'no-store',
    redirect: 'error',
    signal,
  });
  if (response.status === 409) return 'stale';
  if (response.status !== 200) throw new Error();
  const { project, branch, base, proposals } = readProposals(
    await response.json(),
  );
  signal.throwIfAborted();
  if (project !== snapshot.project || branch !== snapshot.branch)
    throw new Error();
  if (base !== snapshot.commit) return 'stale';
  if (
    new Set(proposals.map((item) => item.id)).size !== proposals.length ||
    !proposals.every((item) => matchesDirectPin(snapshot, item))
  )
    throw new Error();
  return proposals.map(({ impact, ...pin }) =>
    impact === undefined ? pin : { ...pin, impact: checkImpact(impact) },
  );
}
