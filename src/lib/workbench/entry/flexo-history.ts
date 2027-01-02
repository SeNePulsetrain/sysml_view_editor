// Shared by the browser and the loopback lab. Deltas are derived from
// complete, single-edit source revisions and bound to the selected head.
import Type from 'typebox';
import { validator } from '../../contracts/validation.ts';
import {
  maxTransferSteps,
  maxHistoryPages,
  parseStructure,
  structureChange,
  structureDraft,
  type StructureEdit,
} from './drawing-source.ts';

const id = Type.String({
  pattern: '^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$',
});
const closed = { additionalProperties: false };
const source = Type.String({ minLength: 1, maxLength: 3500 });
const field = Type.String({ minLength: 1, maxLength: 64 });
const change = Type.Object(
  {
    commit: id,
    parent: id,
    created: Type.Optional(Type.String({ minLength: 24, maxLength: 24 })),
    element: id,
    before: source,
    after: source,
    kind: Type.Union([
      Type.Literal('definition'),
      Type.Literal('addition'),
      Type.Literal('attribute'),
      Type.Literal('rename'),
      Type.Literal('retype'),
      Type.Literal('value'),
    ]),
    owner: field,
    oldName: Type.Union([Type.Null(), field]),
    newName: field,
    oldType: Type.Union([Type.Null(), field]),
    newType: field,
    revertText: Type.Union([source, Type.Null()]),
  },
  closed,
);
const readHistory = validator(
  Type.Object(
    {
      project: id,
      branch: id,
      commit: id,
      text: source,
      more: Type.Boolean(),
      changes: Type.Array(change, { maxItems: maxTransferSteps }),
    },
    closed,
  ),
  'Invalid Flexo history',
);

export type FlexoHistory = ReturnType<typeof readHistory>;
export type HistoryChange = FlexoHistory['changes'][number];
type Version = Pick<FlexoHistory, 'project' | 'branch' | 'commit' | 'text'>;

function consistent(edit: StructureEdit | undefined, item: HistoryChange) {
  return (
    edit &&
    edit.kind === item.kind &&
    edit.owner === item.owner &&
    edit.oldName === item.oldName &&
    edit.newName === item.newName &&
    edit.oldType === item.oldType &&
    edit.newType === item.newType
  );
}

// Never restore an older file wholesale. Even a value that was changed and
// then restored by a later edit must not be silently undone a second time.
export function inverseSource(
  head: string,
  item: Omit<HistoryChange, 'revertText'>,
  newer: readonly HistoryChange[],
) {
  const inverse = structureChange(item.after, item.before);
  if (
    !inverse ||
    newer.some(
      (next) =>
        next.element.toLowerCase() === item.element.toLowerCase() ||
        (next.owner === item.owner && next.oldName === item.newName),
    )
  )
    return null;
  return structureDraft(head, inverse)?.text ?? null;
}

export { maxHistoryPages };

function checkedChanges(history: FlexoHistory, newer: readonly FlexoHistory[]) {
  const pages = [...newer.map(readHistory), history];
  const prior = pages.slice(0, -1);
  if (
    pages.length > maxHistoryPages ||
    (newer.length && !history.changes.length) ||
    prior.some(
      (page) =>
        !page.more ||
        page.commit !== history.commit ||
        page.branch !== history.branch ||
        page.project !== history.project ||
        page.text !== history.text,
    ) ||
    pages.some((page) => page.more && page.changes.length !== maxTransferSteps)
  )
    throw new Error();
  return pages.flatMap((page) => page.changes);
}

function checkSteps(history: FlexoHistory, prior: readonly FlexoHistory[]) {
  let { commit, text } = history;
  const seen = new Set([commit.toLowerCase()]);
  const newer: HistoryChange[] = [];
  for (const item of checkedChanges(history, prior)) {
    const parent = item.parent.toLowerCase();
    if (
      item.commit !== commit ||
      item.after !== text ||
      (item.created !== undefined &&
        new Date(item.created).toISOString() !== item.created) ||
      seen.has(parent) ||
      !consistent(structureChange(item.before, item.after), item) ||
      (item.revertText !== null &&
        item.revertText !== inverseSource(history.text, item, newer))
    )
      throw new Error();
    seen.add(parent);
    newer.push(item);
    text = item.before;
    commit = item.parent;
  }
}

export function validateHistory(
  payload: unknown,
  base: Version,
  newer: readonly FlexoHistory[] = [],
): FlexoHistory {
  try {
    const result = readHistory(payload);
    if (
      result.project !== base.project ||
      result.branch !== base.branch ||
      result.commit !== base.commit ||
      result.text !== base.text ||
      !parseStructure(result.text)
    )
      throw new Error();
    checkSteps(result, newer);
    return result;
  } catch {
    // Avoid surfacing server text and validator diagnostics to a client.
    throw new Error(
      'Could not verify history for this version. Reopen the branch.',
    );
  }
}
