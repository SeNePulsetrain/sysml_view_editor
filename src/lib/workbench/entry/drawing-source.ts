// A deliberately small language for the isolated Flexo drawing. Both the
// browser and the gateway derive a single edit from the two complete sources.
// This is a gate on top of the semantic engines, not a general SysML parser.
export const maxDefinitions = 4;
export const maxParts = 12;
export const maxAttributes = 8;

export type StructurePart = {
  owner: string;
  name: string;
  type: string;
  reference: string;
  typeStart: number;
};
export type StructureAttribute = {
  owner: string;
  name: string;
  value: string;
};
export type Structure = {
  packageName: string;
  owners: string[];
  types: string[];
  parts: StructurePart[];
  attributes: StructureAttribute[];
};
export type StructureEdit = {
  kind: 'definition' | 'addition' | 'rename' | 'retype' | 'attribute' | 'value';
  owner: string;
  oldName: string | null;
  newName: string;
  oldType: string | null;
  newType: string;
};

const id = '[a-zA-Z_][a-zA-Z_0-9]{0,63}';
const packageHeader = new RegExp(`^package (${id}) \\{$`);
const definition = new RegExp(`^    part def (${id})(;| \\{)$`);
const part = new RegExp(`^        part (${id}) : ((?:${id}::)?(${id}));$`);
const attribute = new RegExp(
  `^        attribute (${id}) = (0|[1-9][0-9]{0,5});$`,
);
export const identifier = new RegExp(`^${id}$`);
export const integer = /^(0|[1-9][0-9]{0,5})$/;

type ReportIssue = (line: number, message: string) => void;

type Member = {
  lineNumber: number;
  owner: string;
  kind: 'part' | 'attribute';
  name: string;
  type: string;
  reference: string;
  start: number;
};
type Owner = {
  name: string;
  insert: number;
  empty: boolean;
  members: Member[];
};
type Parsed = { packageName: string; owners: Owner[]; types: string[] };

function readMember(
  line: string,
  owner: string,
  start: number,
  lineNumber: number,
): Member | undefined {
  const match = part.exec(line);
  if (match)
    return {
      owner,
      start,
      lineNumber,
      kind: 'part',
      name: match[1]!,
      type: match[3]!,
      reference: match[2]!,
    };
  const value = attribute.exec(line);
  if (value)
    return {
      owner,
      start,
      lineNumber,
      kind: 'attribute',
      name: value[1]!,
      type: value[2]!,
      reference: value[2]!,
    };
}

function acyclic(owners: Owner[], report?: ReportIssue) {
  const active = new Set<string>();
  const complete = new Set<string>();
  function visit(name: string): boolean {
    if (complete.has(name)) return true;
    active.add(name);
    const owner = owners.find((entry) => entry.name === name);
    for (const member of owner?.members ?? []) {
      if (member.kind !== 'part') continue;
      if (active.has(member.type)) {
        report?.(
          member.lineNumber,
          'This part creates a cycle. Choose a type outside its chain of owners.',
        );
        return false;
      }
      if (!visit(member.type)) return false;
    }
    active.delete(name);
    complete.add(name);
    return true;
  }
  return owners.every((owner) => visit(owner.name));
}

function parse(text: string, report?: ReportIssue): Parsed | undefined {
  if (typeof text !== 'string' || text.length > 3500 || text.includes('\r'))
    return;
  const lines = text.split('\n');
  const packageName = packageHeader.exec(lines[0]!)?.[1];
  if (!packageName || lines.at(-2) !== '}' || lines.at(-1) !== '') return;
  // Drawing retains its fixed prelude. Other packages start with an editable
  // root and have no built-in definitions.
  const drawing = packageName === 'Drawing';
  if (
    drawing &&
    (lines[1] !== '    part def Dot;' ||
      lines[2] !== '    part def Ring;' ||
      lines[3] !== '    part def Canvas {')
  )
    return;
  return parseOwners(
    lines,
    packageName,
    drawing ? ['Dot', 'Ring'] : [],
    report,
  );
}
function parseOwners(
  lines: string[],
  packageName: string,
  builtins: string[],
  report?: ReportIssue,
): Parsed | undefined {
  let i = 1 + builtins.length;
  let offset = lines.slice(0, i).join('\n').length + 1;
  const owners: Owner[] = [];
  const reserved = new Set([packageName, ...builtins]);
  while (i < lines.length - 2) {
    const header = lines[i++]!;
    const head = definition.exec(header);
    if (!head) return;
    if (reserved.has(head[1]!)) {
      report?.(i, 'Use unique names for the package and each definition.');
      return;
    }
    if (owners.length > maxDefinitions) {
      report?.(
        i,
        'Use at most ' +
          (maxDefinitions + 1) +
          ' definitions including the root.',
      );
      return;
    }
    const name = head[1]!;
    reserved.add(name);
    const empty = head[2] === ';';
    offset += header.length + 1;
    const members: Member[] = [];
    if (!empty) {
      while (i < lines.length - 2 && lines[i] !== '    }') {
        const line = lines[i++]!;
        const member = readMember(line, name, offset, i);
        if (!member) return;
        if (members.some((old) => old.name === member.name)) {
          report?.(
            i,
            'Use unique names for parts and attributes in this definition.',
          );
          return;
        }
        members.push(member);
        offset += line.length + 1;
      }
      if (!members.length || lines[i++] !== '    }') return;
    }
    owners.push({ name, empty, members, insert: empty ? offset - 2 : offset });
    if (!empty) offset += 6;
  }

  if (i !== lines.length - 2 || !owners.length) return;
  const types = [...builtins, ...owners.slice(1).map((entry) => entry.name)];
  return verifyStructure({ packageName, owners, types }, reserved, report);
}
function invalidMember(member: Member, source: Parsed, reserved: Set<string>) {
  const { type, reference } = member;
  if (reserved.has(member.name))
    return 'Use a member name distinct from the package and definitions.';
  if (member.kind !== 'part') return;
  if (reference !== type && reference !== source.packageName + '::' + type)
    return 'This type belongs to another package. Use a local part definition.';
  if (type === source.owners[0]!.name)
    return 'The first definition is the root and cannot be used as a part type.';
  if (!source.types.includes(type))
    return 'The part type is missing. Define it in this package.';
}
function verifyStructure(
  source: Parsed,
  reserved: Set<string>,
  report?: ReportIssue,
): Parsed | undefined {
  const { packageName, owners } = source;
  if (
    packageName === 'Drawing' &&
    owners[0]!.members.filter((m) => m.kind === 'part').length < 2
  )
    return;
  let parts = 0,
    attributes = 0;
  for (const member of owners.flatMap((owner) => owner.members)) {
    const issue = invalidMember(member, source, reserved);
    if (issue) {
      report?.(member.lineNumber, issue);
      return;
    }
    if (member.kind === 'part') parts++;
    else attributes++;
    if (parts > maxParts || attributes > maxAttributes) {
      report?.(
        member.lineNumber,
        parts > maxParts
          ? 'Use at most ' + maxParts + ' parts across the package.'
          : 'Use at most ' + maxAttributes + ' attributes across the package.',
      );
      return;
    }
  }
  return acyclic(owners, report) ? source : undefined;
}

function nameOffset(member: Member) {
  return (
    member.start +
    (member.kind === 'part' ? '        part ' : '        attribute ').length
  );
}

function typeOffset(member: Member) {
  return (
    nameOffset(member) +
    member.name.length +
    3 +
    member.reference.length -
    member.type.length
  );
}

export function parseStructure(
  text: string,
  report?: ReportIssue,
): Structure | undefined {
  const source = parse(text, report);
  if (!source) return;
  const parts: StructurePart[] = [],
    attributes: StructureAttribute[] = [];
  for (const { members } of source.owners) {
    for (const member of members) {
      const { owner, name, type, reference } = member;
      if (member.kind === 'part')
        parts.push({
          owner,
          name,
          type,
          reference,
          typeStart: typeOffset(member),
        });
      else attributes.push({ owner, name, value: type });
    }
  }
  return {
    packageName: source.packageName,
    owners: source.owners.map((owner) => owner.name),
    types: source.types,
    parts,
    attributes,
  };
}

function insertion(
  before: string,
  at: number,
  remove: number,
  prefix: string,
  token: string,
  suffix: string,
) {
  const text =
    before.slice(0, at) + prefix + token + suffix + before.slice(at + remove);
  const start = at + prefix.length;
  return { text, start, end: start + token.length };
}

function draft(
  source: Parsed,
  before: string,
  edit: StructureEdit,
  qualified: boolean,
) {
  const { kind, owner, oldName, newName, oldType, newType } = edit;
  if (
    typeof newName !== 'string' ||
    typeof newType !== 'string' ||
    !identifier.test(newName)
  )
    return;
  if (kind === 'definition') {
    if (
      owner !== source.packageName ||
      oldName !== null ||
      oldType !== null ||
      newType !== newName
    )
      return;
    return insertion(
      before,
      before.length - 2,
      0,
      '    part def ',
      newName,
      ';\n',
    );
  }
  const target = source.owners.find((o) => o.name === owner);
  if (!target) return;
  if (kind === 'attribute' || kind === 'addition')
    return appendMember(source, before, target, edit, qualified);
  return editMember(source, before, target, edit);
}
function appendMember(
  source: Parsed,
  before: string,
  target: Owner,
  edit: StructureEdit,
  qualified: boolean,
) {
  const { kind, oldName, newName, oldType, newType } = edit;
  if (oldName !== null || oldType !== null) return;
  const isPart = kind === 'addition';
  if (isPart ? !source.types.includes(newType) : !integer.test(newType)) return;
  const prefix =
    (target.empty ? ' {\n' : '') +
    (isPart ? '        part ' : '        attribute ');
  const suffix =
    (isPart ? (qualified ? ` : ${source.packageName}::` : ' : ') : ' = ') +
    newType +
    ';\n' +
    (target.empty ? '    }' : '');
  return insertion(
    before,
    target.insert,
    target.empty ? 1 : 0,
    prefix,
    newName,
    suffix,
  );
}
function editMember(
  source: Parsed,
  before: string,
  target: Owner,
  edit: StructureEdit,
) {
  const { kind, oldName, newName, oldType, newType } = edit;
  const old = target.members.find((member) => member.name === oldName);
  if (!old || old.type !== oldType) return;
  if (kind === 'rename') {
    if (old.kind !== 'part' || newType !== oldType || old.name === newName)
      return;
    return insertion(before, nameOffset(old), old.name.length, '', newName, '');
  }
  if (old.name !== newName || old.type === newType) return;
  if (
    kind === 'value'
      ? old.kind !== 'attribute' || !integer.test(newType)
      : kind !== 'retype' ||
        old.kind !== 'part' ||
        !source.types.includes(newType)
  )
    return;
  return insertion(before, typeOffset(old), old.type.length, '', newType, '');
}

export function structureDraft(before: string, edit: StructureEdit) {
  const source = parse(before);
  if (!source) return;
  const result = draft(source, before, edit, true);
  if (result && parse(result.text)) return result;
}

// The candidate must replay byte-for-byte, including qualification and order.
// A successful replay disallows even a second otherwise valid edit.
export function structureChange(
  before: string,
  after: string,
): StructureEdit | undefined {
  const source = parse(before),
    next = parse(after);
  if (
    !source ||
    !next ||
    source.packageName !== next.packageName ||
    before === after
  )
    return;
  function check(edit: StructureEdit, qualified = true) {
    if (draft(source!, before, edit, qualified)?.text === after) return edit;
  }
  if (next.owners.length === source.owners.length + 1) {
    const name = next.owners.at(-1)!.name;
    return check({
      kind: 'definition',
      owner: source.packageName,
      oldName: null,
      newName: name,
      oldType: null,
      newType: name,
    });
  }
  if (next.owners.length !== source.owners.length) return;
  for (const [index, target] of next.owners.entries()) {
    const original = source.owners[index]!;
    const owner = target.name;
    if (owner !== original.name) return;
    for (const [position, item] of target.members.entries()) {
      const old = original.members[position];
      const newName = item.name,
        newType = item.type;
      if (!old)
        return check(
          {
            kind: item.kind === 'part' ? 'addition' : 'attribute',
            owner,
            oldName: null,
            newName,
            oldType: null,
            newType,
          },
          item.reference !== item.type,
        );
      if (old.kind !== item.kind) return;
      if (old.name === newName && old.reference === item.reference) continue;
      const kind =
        old.name !== newName
          ? 'rename'
          : item.kind === 'part'
            ? 'retype'
            : 'value';
      return check({
        kind,
        owner,
        oldName: old.name,
        newName,
        oldType: old.type,
        newType,
      });
    }
  }
}

export type Transfer = {
  kind: 'independent' | 'conflict' | 'same';
  text: string;
};

// Only replay a single verified edit on a single successor. The gateway also
// checks element identities and the complete server graph before adoption.
export function transferChange(
  base: string,
  local: string,
  current: string,
): Transfer | undefined {
  const edit = structureChange(base, local);
  const other = structureChange(base, current);
  const origin = parse(base);
  const latest = parse(current);
  if (!edit || !other || !origin || !latest) return;
  if (local === current) return { kind: 'same', text: current };
  const sameMember =
    edit.oldName !== null &&
    other.owner === edit.owner &&
    other.oldName === edit.oldName;
  const conflict = sameMember && other.kind === edit.kind;
  const replay = sameMember ? followMember(edit, other) : edit;
  // For an addition the short and package-qualified type names are distinct
  // spellings. Recover the exact spelling from the source that was reviewed.
  const qualified = draft(origin, base, edit, true)?.text === local;
  if (!qualified && draft(origin, base, edit, false)?.text !== local) return;
  const text = draft(latest, current, replay, qualified)?.text;
  if (!text || !structureChange(current, text)) return;
  return { kind: conflict ? 'conflict' : 'independent', text };
}

function followMember(
  edit: StructureEdit,
  other: StructureEdit,
): StructureEdit {
  return {
    ...edit,
    oldName: other.newName,
    oldType: other.newType,
    newName: edit.kind === 'rename' ? edit.newName : other.newName,
    newType: edit.kind === 'rename' ? other.newType : edit.newType,
  };
}

// Bound the history work per request. Each step needs two projections and
// an independent graph check before it can become the next comparison base.
export const maxTransferSteps = 4;
export const maxHistoryPages = 16;

export function transferSequence(
  base: string,
  local: string,
  steps: readonly string[],
  scope: 'request' | 'verified-history' = 'request',
): Transfer | undefined {
  const limit =
    scope === 'verified-history'
      ? maxHistoryPages * maxTransferSteps
      : maxTransferSteps;
  if (!steps.length || steps.length > limit) return;
  let proposal: Transfer | undefined;
  let previous = base;
  for (const current of steps) {
    // Once another writer made the same edit there is nothing to replay.
    // A later edit may have superseded it. Offer only the verified head.
    if (proposal?.kind === 'same') return;
    const candidate: Transfer | undefined = transferChange(
      previous,
      proposal?.text ?? local,
      current,
    );
    if (!candidate) return;
    const conflict =
      proposal?.kind === 'conflict' && candidate.kind === 'independent';
    proposal = conflict
      ? { kind: 'conflict', text: candidate.text }
      : candidate;
    previous = current;
  }
  return proposal;
}
