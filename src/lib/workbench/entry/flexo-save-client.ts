import Type from 'typebox';
import { validator } from '$lib/contracts/validation';
import type { ProjectBundle } from '$lib/workspace/persistence';
import type { FlexoSnapshot } from './flexo-client';
import {
  identifier,
  integer,
  maxParts,
  parseStructure,
  structureChange,
  structureDraft,
  type Structure,
  type StructureEdit,
  type StructurePart,
} from './drawing-source';

const id = Type.String({
  pattern: '^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$',
});
const closed = { additionalProperties: false };
const name = Type.String({ pattern: identifier.source });
const partType = Type.Union([Type.Literal('Dot'), Type.Literal('Ring')]);
const declaration = /^        part (\S+) : ((?:Drawing::)?(Dot|Ring));$/;
const reviewIdentity = {
  ticket: id,
  project: id,
  branch: id,
  commit: id,
  element: id,
  oldName: Type.Union([Type.Null(), name]),
  newName: name,
};
const canvasReview = validator(
  Type.Object(
    {
      ...reviewIdentity,
      oldType: Type.Union([Type.Null(), partType]),
      newType: partType,
    },
    closed,
  ),
  'Invalid Flexo review',
);
const typeOrValue = Type.Union([
  name,
  Type.String({ pattern: integer.source }),
]);
const extendedReview = validator(
  Type.Object(
    {
      ...reviewIdentity,
      owner: name,
      kind: Type.Union([
        Type.Literal('definition'),
        Type.Literal('attribute'),
        Type.Literal('value'),
        Type.Literal('addition'),
        Type.Literal('rename'),
        Type.Literal('retype'),
      ]),
      oldType: Type.Union([Type.Null(), typeOrValue]),
      newType: typeOrValue,
    },
    closed,
  ),
  'Invalid Flexo review',
);
export type ChangeKind = StructureEdit['kind'];
export type FlexoReview = ReturnType<typeof extendedReview> & {
  readonly text: string;
};
const receipt = validator(
  Type.Object({ commit: id }, closed),
  'Invalid Flexo commit',
);
export class FlexoBlockedError extends Error {}
export class FlexoConflictError extends FlexoBlockedError {}

const unknownOutcome =
  'The save outcome is unknown. Check the Flexo branch before trying again. Your local copy is unchanged.';

function appliedSource(project: ProjectBundle) {
  const [file] = project.documents;
  const [draft] = project.drafts;
  if (
    !file ||
    project.documents.length !== 1 ||
    file.name !== 'generated.sysml' ||
    !draft ||
    project.drafts.length !== 1 ||
    draft.name !== file.name
  ) {
    throw new Error(
      'Only the original generated.sysml file can be saved in this demo.',
    );
  }
  if (file.text !== draft.text)
    throw new Error('Apply or discard your draft before saving to Flexo.');
  return file.text;
}

export function matchesReview(
  project: ProjectBundle,
  result: Pick<FlexoReview, 'text'>,
) {
  try {
    return appliedSource(project) === result.text;
  } catch {
    return false;
  }
}

// Older gateways can serve a Canvas with Dot as its only part type.
// Keep the original grammar and review protocol unless extensions are enabled.
function parseCanvas(text: string): Structure | undefined {
  const lines = text.split('\n');
  const hasRing = lines[2] === '    part def Ring;';
  const canvas = hasRing ? 3 : 2;
  if (
    lines[0] !== 'package Drawing {' ||
    lines[1] !== '    part def Dot;' ||
    lines[canvas] !== '    part def Canvas {' ||
    lines.slice(-3).join('\n') !== '    }\n}\n'
  )
    return;
  const declarations = lines.slice(canvas + 1, -3);
  if (declarations.length < 2 || declarations.length > maxParts) return;
  const parts: StructurePart[] = [];
  for (const line of declarations) {
    const match = declaration.exec(line);
    if (!match) return;
    const [, name, reference, type] = match;
    if (
      !name ||
      !identifier.test(name) ||
      !reference ||
      (type !== 'Dot' && !(hasRing && type === 'Ring')) ||
      parts.some((part) => part.name === name)
    )
      return;
    const typeStart = text.indexOf(line) + line.lastIndexOf(type);
    parts.push({ owner: 'Canvas', name, type, reference, typeStart });
  }
  return {
    packageName: 'Drawing',
    parts,
    owners: ['Canvas'],
    types: hasRing ? ['Dot', 'Ring'] : ['Dot'],
    attributes: [],
  };
}

export type DrawingControls = Structure & {
  snapshot: FlexoSnapshot;
  canAdd: boolean;
  canRetype: boolean;
  unavailable?: string;
};

function unavailable(
  snapshot: FlexoSnapshot,
  project: ProjectBundle,
  blocked: boolean,
) {
  if (blocked) return 'Reopen the Flexo branch to edit this drawing.';
  try {
    if (appliedSource(project) !== snapshot.text)
      return 'Save your local change to Flexo or undo it before editing another part.';
  } catch (error) {
    return error instanceof Error
      ? error.message
      : 'Resolve your local changes first.';
  }
}

export function drawingControls(
  snapshot: FlexoSnapshot,
  project: ProjectBundle,
  blocked: boolean,
): DrawingControls | undefined {
  if (
    !snapshot.canRename ||
    (snapshot.canExtend && !(snapshot.canAppend && snapshot.canRetype))
  )
    return;
  const drawing = snapshot.canExtend
    ? parseStructure(snapshot.text)
    : parseCanvas(snapshot.text);
  if (!drawing) return;
  return {
    ...drawing,
    snapshot,
    canAdd: !!snapshot.canAppend && drawing.parts.length < maxParts,
    canRetype: !!snapshot.canRetype && drawing.types.length > 1,
    unavailable: unavailable(snapshot, project, blocked),
  };
}

function nameProblem(drawing: DrawingControls, edit: StructureEdit) {
  const { kind, owner, newName } = edit;
  if (!newName || kind === 'retype' || kind === 'value') return;
  if (!identifier.test(newName))
    return 'Use up to 64 letters, digits or underscores. Start with a letter or underscore.';
  const reserved =
    drawing.snapshot.canExtend &&
    (newName === drawing.packageName ||
      drawing.owners.includes(newName) ||
      drawing.types.includes(newName));
  if (reserved)
    return kind === 'definition'
      ? 'Choose a unique definition name.'
      : 'Choose a name distinct from all drawing types.';
  const duplicate = [...drawing.parts, ...drawing.attributes].some(
    (item) => item.owner === owner && item.name === newName,
  );
  if (duplicate)
    return drawing.snapshot.canExtend
      ? owner + ' already has a part or attribute with this name.'
      : 'Canvas already has a part with this name.';
}

export function drawingEditProblem(
  drawing: DrawingControls,
  edit: StructureEdit,
) {
  const problem = nameProblem(drawing, edit);
  if (problem) return problem;
  const { kind, newName, newType } = edit;
  if (
    (kind === 'value' || kind === 'attribute') &&
    newType &&
    !integer.test(newType)
  )
    return 'Use a whole number from 0 to 999999.';
  if (
    !drawing.snapshot.canExtend ||
    !newName ||
    !newType ||
    (kind === 'value' && edit.oldType === newType)
  )
    return;
  if (!structureDraft(drawing.snapshot.text, edit))
    return kind === 'addition' || kind === 'retype'
      ? 'Choose a different type. A part cannot contain itself, even indirectly.'
      : 'This change is unavailable. Check the name and owner.';
}

export type DrawingDraft = {
  snapshot: FlexoSnapshot;
  edit: StructureEdit;
};

function canvasTypeDraft(drawing: DrawingControls, edit: StructureEdit) {
  const part = drawing.parts.find((part) => part.name === edit.oldName);
  if (
    !drawing.canRetype ||
    !part ||
    edit.owner !== 'Canvas' ||
    edit.kind !== 'retype' ||
    edit.newName !== part.name ||
    edit.oldType !== part.type ||
    edit.newType !== (part.type === 'Dot' ? 'Ring' : 'Dot')
  )
    return;
  const start = part.typeStart;
  const source = drawing.snapshot.text;
  const text =
    source.slice(0, start) +
    edit.newType +
    source.slice(start + part.type.length);
  return { text, start, end: start + edit.newType.length };
}

export function prepareDrawingDraft(
  { snapshot, edit }: DrawingDraft,
  project: ProjectBundle,
) {
  const drawing = drawingControls(snapshot, project, false);
  if (drawing?.unavailable) throw new Error(drawing.unavailable);
  const draft =
    drawing &&
    (snapshot.canExtend
      ? structureDraft(snapshot.text, edit)
      : canvasTypeDraft(drawing, edit));
  if (!draft)
    throw new Error('This change is unavailable. Reopen Edit drawing.');
  return { file: 'generated.sysml', ...draft };
}

function canvasChange(
  snapshot: FlexoSnapshot,
  text: string,
): StructureEdit | undefined {
  const original = parseCanvas(snapshot.text);
  const current = parseCanvas(text);
  if (!original || !current || original.types.length !== current.types.length)
    return;
  const before = original.parts;
  const after = current.parts;
  const changes = after.filter(
    (part, index) =>
      part.name !== before[index]?.name ||
      part.reference !== before[index]?.reference,
  );
  if (changes.length !== 1) return;
  const next = changes[0]!;
  const previous = before[after.indexOf(next)];
  let kind: ChangeKind;
  if (!previous && snapshot.canAppend && after.length === before.length + 1) {
    kind = 'addition';
  } else if (previous && after.length === before.length) {
    if (previous.name !== next.name && previous.reference === next.reference)
      kind = 'rename';
    else if (
      snapshot.canRetype &&
      previous.name === next.name &&
      previous.type !== next.type
    )
      kind = 'retype';
    else return;
  } else return;
  return {
    kind,
    owner: 'Canvas',
    oldName: previous?.name ?? null,
    oldType: previous?.type ?? null,
    newName: next.name,
    newType: next.type,
  };
}

function proposedChange(snapshot: FlexoSnapshot, project: ProjectBundle) {
  const text = appliedSource(project);
  const change =
    snapshot.canRename &&
    (snapshot.canExtend
      ? snapshot.canRetype &&
        snapshot.canAppend &&
        structureChange(snapshot.text, text)
      : canvasChange(snapshot, text));
  if (change) return { ...change, text };
  if (snapshot.canExtend)
    throw new Error('Apply one supported change to the drawing before saving.');
  if (snapshot.canRetype)
    throw new Error(
      snapshot.canAppend
        ? 'Rename one part, change one part type or append one part to Canvas before saving.'
        : 'Rename one part or change one part type before saving.',
    );
  throw new Error(
    snapshot.canAppend
      ? 'Rename one part or append one part to Canvas before saving.'
      : 'Change only one part name in generated.sysml before saving.',
  );
}

async function post(
  operation: 'review' | 'commit',
  body: Record<string, string>,
  signal: AbortSignal,
) {
  const saving = operation === 'commit';
  const response = await fetch('/flexo-api/' + operation, {
    method: 'POST',
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'X-Flexo-Client': 'editor', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    // A stalled connection must eventually release the confirmation dialog.
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(saving ? 480_000 : 90_000),
    ]),
  }).catch(() => {
    if (saving) throw new FlexoBlockedError(unknownOutcome);
    throw new Error('Could not reach the Flexo gateway for review.');
  });
  if (response.status === 412) {
    throw new FlexoConflictError(
      'The Flexo branch has changed. Reopen it before trying again. Your local copy is unchanged.',
    );
  }
  if (
    response.status === 502 ||
    (saving && (response.status >= 500 || response.status === 408))
  )
    throw new FlexoBlockedError(unknownOutcome);
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    if (
      response.status === 409 &&
      data &&
      typeof data === 'object' &&
      'code' in data &&
      data.code === 'branch-busy'
    )
      throw new FlexoConflictError(
        'Another save is in progress on this Flexo branch. Reopen it before trying again. Your local copy is unchanged.',
      );
    const reason =
      data && typeof data === 'object' && 'error' in data && data.error;
    const fallback =
      response.status === 409
        ? 'This review is no longer valid. Check the Flexo branch before trying again.'
        : `Flexo ${operation} failed (HTTP ${response.status}).`;
    throw new Error(
      typeof reason === 'string' && reason.trim() ? reason : fallback,
    );
  }
  return data;
}

export function prepareReview(
  snapshot: FlexoSnapshot,
  bundle: ProjectBundle,
  signal: AbortSignal,
) {
  const change = proposedChange(snapshot, bundle);
  return {
    kind: change.kind,
    text: change.text,
    response: reviewChange(snapshot, change, signal),
  };
}

async function reviewChange(
  snapshot: FlexoSnapshot,
  change: ReturnType<typeof proposedChange>,
  signal: AbortSignal,
) {
  const { project, branch, commit } = snapshot;
  const { text, oldName, newName, oldType, newType, kind, owner } = change;
  const response = await post(
    'review',
    { project, branch, commit, text },
    signal,
  );
  try {
    const result = snapshot.canExtend
      ? extendedReview(response)
      : { ...canvasReview(response), owner: 'Canvas', kind };
    if (
      result.project === project &&
      result.branch === branch &&
      result.commit === commit &&
      result.kind === kind &&
      result.owner === owner &&
      result.oldName === oldName &&
      result.newName === newName &&
      result.oldType === oldType &&
      result.newType === newType
    )
      return { ...result, text };
  } catch {
    // Never expose a malformed gateway response or its ticket in error text.
  }
  throw new Error(
    'The Flexo review does not match this change. Nothing was saved.',
  );
}

export async function commitChange(result: FlexoReview, signal: AbortSignal) {
  const response = await post('commit', { ticket: result.ticket }, signal);
  try {
    const { commit } = receipt(response);
    if (commit === result.commit) throw new Error();
    return commit;
  } catch {
    throw new FlexoBlockedError(unknownOutcome);
  }
}
