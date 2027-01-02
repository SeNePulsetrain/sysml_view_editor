import Type, { type Static } from 'typebox';
import { validator } from '$lib/contracts/validation';
import { structureChange, maxTransferSteps } from './drawing-source';
import { sourceLimits } from '$lib/workspace/project';
import { resolveFlexoSources } from '$lib/workspace/project/flexo-sources';

const id = Type.String({
  pattern: '^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$',
});
const closed = { additionalProperties: false };
const choice = Type.Object(
  {
    id,
    name: Type.String({ minLength: 1 }),
  },
  closed,
);
const positive = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
export const flexoRevision = Type.Object(
  { commit: id, text: Type.String({ minLength: 1, maxLength: 3500 }) },
  closed,
);
type Revision = Static<typeof flexoRevision>;

export function verifySourceSteps(base: Revision, steps: readonly Revision[]) {
  const seen = new Set([base.commit.toLowerCase()]);
  let previous = base.text;
  for (const step of steps) {
    const commit = step.commit.toLowerCase();
    if (seen.has(commit) || !structureChange(previous, step.text))
      throw new Error();
    seen.add(commit);
    previous = step.text;
  }
}

const snapshot = Type.Object(
  {
    project: id,
    branch: id,
    commit: id,
    count: positive,
    pages: positive,
    dependencies: Type.Optional(Type.Unknown()),
    canRepin: Type.Optional(Type.Literal(true)),
    canRename: Type.Optional(Type.Literal(true)),
    canAppend: Type.Optional(Type.Literal(true)),
    canRetype: Type.Optional(Type.Literal(true)),
    canExtend: Type.Optional(Type.Literal(true)),
    canResolve: Type.Optional(Type.Literal(true)),
    canShareViews: Type.Optional(Type.Literal(true)),
    canHistory: Type.Optional(Type.Literal(true)),
    update: Type.Optional(
      Type.Object(
        {
          ticket: id,
          previous: Type.Array(flexoRevision, {
            minItems: 1,
            maxItems: maxTransferSteps,
          }),
        },
        closed,
      ),
    ),
    text: Type.String({ minLength: 1, maxLength: sourceLimits.bytes }),
  },
  closed,
);
const readChoices = validator(Type.Array(choice), 'Invalid Flexo choices');
const readSnapshot = validator(snapshot, 'Invalid Flexo snapshot');

export type FlexoChoice = Static<typeof choice>;
export type FlexoSnapshot = Omit<
  ReturnType<typeof readSnapshot>,
  'dependencies'
> & {
  sources?: ReturnType<typeof resolveFlexoSources>;
  directLibraries?: readonly string[];
  projectName: string;
  branchName: string;
};
export type FlexoSelection = { project?: FlexoChoice; branch?: FlexoChoice };
export type FlexoData = {
  projects?: readonly FlexoChoice[];
  incomplete?: boolean;
  branches?: readonly FlexoChoice[];
  snapshot?: FlexoSnapshot;
};

function validCapabilities(result: ReturnType<typeof readSnapshot>) {
  if (result.canShareViews && !result.canResolve) return false;
  if ((result.canResolve || result.canHistory) && !result.canExtend)
    return false;
  return (
    !result.canExtend ||
    (result.canRename && result.canAppend && result.canRetype)
  );
}

function canWrite(result: ReturnType<typeof readSnapshot>) {
  return (
    result.canRename ||
    result.canAppend ||
    result.canRetype ||
    result.canExtend ||
    result.canResolve ||
    result.canHistory ||
    result.canShareViews
  );
}

function loadSnapshot(
  body: unknown,
  project: FlexoChoice,
  branch: FlexoChoice,
): FlexoData {
  const { dependencies, ...result } = readSnapshot(body);
  if (result.update) {
    if (canWrite(result) || result.text.length > 3500) throw new Error();
    const [base, ...other] = result.update.previous;
    verifySourceSteps(base!, [...other, result]);
  }
  if (
    result.project !== project.id ||
    result.branch !== branch.id ||
    !result.text.trim() ||
    !validCapabilities(result)
  )
    throw new Error();
  if (result.canRepin && dependencies === undefined) throw new Error();
  if (dependencies !== undefined && (result.update || canWrite(result)))
    throw new Error();
  const sources =
    dependencies !== undefined
      ? resolveFlexoSources(result, dependencies)
      : undefined;
  return {
    snapshot: {
      ...result,
      ...(sources ? { sources, directLibraries: sources.directLibraries } : {}),
      projectName: project.name,
      branchName: branch.name,
    },
  };
}

export async function loadFlexo(
  selection: FlexoSelection,
  signal: AbortSignal,
): Promise<FlexoData> {
  const { project, branch } = selection;
  let path = '/flexo-api/projects';
  if (project) path += `/${project.id}/branches`;
  if (branch) path += `/${branch.id}/snapshot`;
  const response = await fetch(path, {
    headers: { 'X-Flexo-Client': 'editor' },
    credentials: flexoCredentials(),
    redirect: 'error',
    cache: 'no-store',
    signal,
  }).catch(() => {
    throw new Error('Could not reach the Flexo gateway.');
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      body && typeof body === 'object' && 'error' in body && body.error;
    throw new Error(
      typeof message === 'string' && message.trim()
        ? message
        : `Flexo request failed (HTTP ${response.status}).`,
    );
  }
  // Schema diagnostics can include source text. Keep them out of the dialog.
  try {
    if (!project || !branch) {
      const items = readChoices(body);
      if (new Set(items.map((item) => item.id)).size !== items.length)
        throw new Error();
      if (project) return { branches: items };
      return {
        projects: items,
        incomplete: response.headers.get('X-Flexo-Incomplete') === '1',
      };
    }
    return loadSnapshot(body, project, branch);
  } catch {
    throw new Error('Flexo returned incomplete or mismatched data.');
  }
}

// Only the opt-in team launcher challenges for a browser account.
export function flexoCredentials(): RequestCredentials {
  return typeof document !== 'undefined' &&
    document.querySelector('meta[name="flexo-team"][content="enabled"]')
    ? 'same-origin'
    : 'omit';
}
