import Type, { type Static } from 'typebox';
import { validator } from '$lib/contracts/validation';
import { sourceLimits } from '$lib/workspace/project';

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
const snapshot = Type.Object(
  {
    project: id,
    branch: id,
    commit: id,
    count: positive,
    pages: positive,
    canRename: Type.Optional(Type.Literal(true)),
    canAppend: Type.Optional(Type.Literal(true)),
    canRetype: Type.Optional(Type.Literal(true)),
    canExtend: Type.Optional(Type.Literal(true)),
    canResolve: Type.Optional(Type.Literal(true)),
    text: Type.String({ minLength: 1, maxLength: sourceLimits.bytes }),
  },
  closed,
);
const readChoices = validator(Type.Array(choice), 'Invalid Flexo choices');
const readSnapshot = validator(snapshot, 'Invalid Flexo snapshot');

export type FlexoChoice = Static<typeof choice>;
export type FlexoSnapshot = Static<typeof snapshot> & {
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

function loadSnapshot(
  body: unknown,
  project: FlexoChoice,
  branch: FlexoChoice,
): FlexoData {
  const result = readSnapshot(body);
  if (
    result.project !== project.id ||
    result.branch !== branch.id ||
    !result.text.trim() ||
    (result.canResolve && !result.canExtend) ||
    (result.canExtend &&
      !(result.canRename && result.canAppend && result.canRetype))
  )
    throw new Error();
  return {
    snapshot: {
      ...result,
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
    credentials: 'omit',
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
