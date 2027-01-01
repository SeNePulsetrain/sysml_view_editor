import Type from 'typebox';
import { validator } from '$lib/contracts/validation';
import { sourceLimits } from '$lib/workspace/project';
import {
  loadFlexo,
  verifySourceSteps,
  flexoRevision,
  type FlexoSnapshot,
} from './flexo-client';
import { readHistory } from './flexo-history-client';
import type { FlexoReview } from './flexo-save-client';
import {
  transferSequence,
  maxTransferSteps,
  structureChange,
  type Transfer,
} from './drawing-source';

const id = Type.String({
  pattern: '^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$',
});
const closed = { additionalProperties: false };
const source = Type.String({ minLength: 1, maxLength: 3500 });
const receipt = { project: id, branch: id, commit: id, ticket: id };
const readReceipt = validator(
  Type.Object(receipt, closed),
  'Invalid transfer receipt',
);
const readCheck = validator(
  Type.Object(
    {
      ...receipt,
      base: id,
      notation: Type.String({ minLength: 1, maxLength: sourceLimits.bytes }),
      text: source,
      local: source,
      intermediate: Type.Optional(
        Type.Array(flexoRevision, {
          minItems: 1,
          maxItems: maxTransferSteps - 1,
        }),
      ),
      transfer: Type.Union([
        Type.Null(),
        Type.Object(
          {
            kind: Type.Union([
              Type.Literal('conflict'),
              Type.Literal('same'),
              Type.Literal('independent'),
            ]),
            text: source,
          },
          closed,
        ),
      ]),
    },
    closed,
  ),
  'Invalid transfer preview',
);

export type Preview = {
  snapshot: FlexoSnapshot;
  ticket: string | null;
  transfer: Transfer | null;
  steps: number;
};
export type StagedTransfer = {
  base: FlexoSnapshot;
  review: FlexoReview | { text: string };
  snapshot: FlexoSnapshot;
  text: string;
};

async function post(
  action: 'check' | 'accept',
  body: Record<string, string>,
  signal: AbortSignal,
) {
  const response = await fetch('/flexo-api/transfer/' + action, {
    method: 'POST',
    mode: 'same-origin',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    headers: { 'X-Flexo-Client': 'editor', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
  });
  if (!response.ok) throw new Error();
  return (await response.json()) as unknown;
}
function verifyProposal(
  base: FlexoSnapshot,
  current: FlexoSnapshot,
  rejected: Pick<FlexoReview, 'text' | 'ticket'>,
  data: ReturnType<typeof readCheck>,
) {
  const { project, branch } = base;
  const { commit } = current;
  if (
    data.project !== project ||
    data.branch !== branch ||
    data.base !== base.commit ||
    data.commit !== commit ||
    data.ticket === rejected.ticket ||
    data.local !== rejected.text ||
    data.notation !== current.text ||
    !structureChange(base.text, data.local)
  )
    throw new Error();
  const steps = [...(data.intermediate ?? []), data];
  verifySourceSteps(base, steps);
  const transfer = transferSequence(
    base.text,
    data.local,
    steps.map((step) => step.text),
  );
  if (
    data.transfer?.kind !== transfer?.kind ||
    data.transfer?.text !== transfer?.text
  )
    throw new Error();
  return transfer;
}
// A concurrent editor can move the branch before the first review.
// Without a gateway ticket only reconcile an ancestor proven by this
// session's current, verified history. This does not move its checkpoint.
async function reconcileUnreviewed(
  base: FlexoSnapshot,
  current: FlexoSnapshot,
  local: string,
  signal: AbortSignal,
): Promise<Preview> {
  if (
    !base.canHistory ||
    !current.canHistory ||
    !current.canResolve ||
    !structureChange(base.text, local)
  )
    throw new Error();
  const { changes } = await readHistory(current, signal, []);
  const index = changes.findIndex(
    (change) => change.parent === base.commit && change.before === base.text,
  );
  if (index < 0) throw new Error();
  const steps = changes.slice(0, index + 1).reverse();
  return {
    snapshot: current,
    ticket: null,
    steps: steps.length,
    transfer:
      transferSequence(
        base.text,
        local,
        steps.map((step) => step.after),
      ) ?? null,
  };
}

export async function checkTransfer(
  base: FlexoSnapshot,
  current: FlexoSnapshot,
  rejected: Pick<FlexoReview, 'text' | 'ticket'> | { text: string },
  signal: AbortSignal,
): Promise<Preview> {
  try {
    const { project, branch } = base;
    const { commit, count, pages } = current;
    if (
      !base.canResolve ||
      !base.canExtend ||
      current.project !== project ||
      current.branch !== branch ||
      commit === base.commit
    )
      throw new Error();
    if (!('ticket' in rejected))
      return await reconcileUnreviewed(base, current, rejected.text, signal);
    const data = readCheck(
      await post(
        'check',
        { project, branch, base: base.commit, commit, ticket: rejected.ticket },
        signal,
      ),
    );
    const transfer = verifyProposal(base, current, rejected, data);
    return {
      snapshot: { ...base, commit, count, pages, text: data.text },
      ticket: data.ticket,
      steps: (data.intermediate?.length ?? 0) + 1,
      transfer: transfer ?? null,
    };
  } catch {
    throw new Error(
      'Could not verify the transfer. Keep your local copy and check the branch.',
    );
  }
}

export async function acceptTransfer(
  { snapshot, ticket }: Pick<Preview, 'snapshot' | 'ticket'>,
  signal: AbortSignal,
) {
  try {
    const { project, branch, commit } = snapshot;
    if (ticket === null) {
      const current = await loadFlexo(
        {
          project: { id: project, name: snapshot.projectName },
          branch: { id: branch, name: snapshot.branchName },
        },
        signal,
      );
      if (
        !current.snapshot?.canHistory ||
        !current.snapshot.canResolve ||
        current.snapshot.commit !== commit ||
        current.snapshot.text !== snapshot.text
      )
        throw new Error();
      return;
    }
    const data = readReceipt(
      await post('accept', { project, branch, ticket }, signal),
    );
    if (
      data.project !== project ||
      data.branch !== branch ||
      data.commit !== commit ||
      data.ticket !== ticket
    )
      throw new Error();
  } catch {
    throw new Error(
      'Could not confirm the new base. Your draft is unchanged. Refresh the comparison or reopen the branch.',
    );
  }
}
