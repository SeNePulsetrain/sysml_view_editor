import type { SemanticCommand } from './index';
import type { ModelSnapshot, SourceDocument, SourceLocation } from '../project';
import type { EvaluatedView } from '../views';
import type { TransformationResult } from './evidence';
import {
  structuralPorts,
  compatiblePorts,
  validateConnection,
  checkConnectionResult,
} from './structure';

export type ConnectionEdit = Extract<
  SemanticCommand,
  { kind: 'editConnection' }
>;
type Connection = Extract<SemanticCommand, { kind: 'connectPorts' }>;
type Endpoint = Connection['from'];

function same(a: Endpoint, b: Endpoint) {
  return a.usage === b.usage && a.port === b.port;
}

export function connectionForEdit(
  model: ModelSnapshot,
  view: EvaluatedView | null,
  id: string,
) {
  const element = model.elements.find((item) => item.id === id);
  if (
    !element?.ownerId ||
    element.kind !== 'connectionUsage' ||
    !view?.artifact ||
    !/^[A-Za-z_]\w*(?:::[A-Za-z_]\w*)+$/.test(id)
  )
    return;
  const owner = element.ownerId;
  const matches = view.correspondence.filter(
    (item) =>
      item.subject.qualifiedName === id && item.symbol.startsWith('edge:'),
  );
  if (matches.length !== 1) return;
  const correspondence = matches[0]!;
  const origin = correspondence.subject.origin;
  const edge = view.artifact.edges.find(
    (_, i) => correspondence.symbol === 'edge:' + i,
  );
  if (!origin || !origin.length || edge?.kind !== 'connection') return;
  const ports = structuralPorts(model, view);
  function find(node: string, port: string | undefined) {
    const occurrence = view!.artifact!.nodes.find((item) => item.id === node);
    if (!port || !occurrence?.ports?.some((item) => item.id === port)) return;
    return ports.find(
      (item) => item.symbol === port && item.usage.startsWith(owner + '::'),
    );
  }
  const from = find(edge.from, edge.fromPort),
    to = find(edge.to, edge.toPort);
  if (!from || !to || !compatiblePorts(from, to)) return;
  return { owner, name: element.name, origin, from, to };
}

export function proposedConnection(command: ConnectionEdit): Connection {
  const { owner, name, view, from, to, change } = command;
  if (change === 'remove')
    throw new Error('Removed connections have no replacement.');
  return {
    kind: 'connectPorts',
    owner,
    name,
    view,
    from,
    to,
    [change.end]: { usage: change.usage, port: change.port },
  };
}

export function validateConnectionEdit(
  model: ModelSnapshot,
  view: EvaluatedView,
  command: ConnectionEdit,
) {
  const existing = connectionForEdit(
    model,
    view,
    command.owner + '::' + command.name,
  );
  if (
    !existing ||
    command.view !== view.view ||
    existing.owner !== command.owner ||
    existing.name !== command.name ||
    !same(existing.from, command.from) ||
    !same(existing.to, command.to)
  )
    throw new Error(
      'The selected connection or one of its original ends has changed.',
    );
  if (command.change !== 'remove') {
    if (same(command[command.change.end], command.change))
      throw new Error('Choose a different port.');
    validateConnection(model, view, proposedConnection(command));
  }
  return existing.origin;
}

export function checkConnectionEditResult(
  model: ModelSnapshot,
  view: EvaluatedView,
  command: ConnectionEdit,
) {
  const id = command.owner + '::' + command.name;
  if (
    view.status !== 'complete' ||
    view.renderStatus !== 'available' ||
    view.artifact?.kind !== 'interconnection' ||
    view.view !== command.view
  )
    throw new Error('Could not verify the updated interconnection view.');
  if (command.change === 'remove') {
    if (view.correspondence.some((item) => item.subject.qualifiedName === id))
      throw new Error('The removed connection is still present in this view.');
    return;
  }
  const next = proposedConnection(command);
  checkConnectionResult(model, view, next);
  if (!connectionForEdit(model, view, id))
    throw new Error('The changed connection is ambiguous.');
}

// Accept only an unadorned connection. Refuse to replace annotations,
// comments, bodies, multiplicities or other source owned by the declaration.
function replacement(text: string, command: ConnectionEdit) {
  const match =
    /^(connection[ \t]+(\w+)[ \t]+connect[ \t]+)([\w:]+)\.(\w+)([ \t]+to[ \t]+)([\w:]+)\.(\w+)([ \t]*;)$/.exec(
      text,
    );
  const { name, owner, from, to, change } = command;
  function valid(usage: string, port: string, endpoint: Endpoint) {
    return (
      (usage === endpoint.usage || owner + '::' + usage === endpoint.usage) &&
      port === endpoint.port
    );
  }
  if (
    !match ||
    match[2] !== name ||
    !valid(match[3]!, match[4]!, from) ||
    !valid(match[6]!, match[7]!, to)
  )
    throw new Error(
      'Only plain, named, single-line port connections can be edited. Use the source editor for other forms.',
    );
  if (change === 'remove') return '';
  const end = (which: 'from' | 'to', usage: string) => {
    const current = command[which];
    if (change.end !== which) return usage + '.' + current.port;
    const updated = current.usage === change.usage ? usage : change.usage;
    return updated + '.' + change.port;
  };
  return (
    match[1]! +
    end('from', match[3]!) +
    match[5]! +
    end('to', match[6]!) +
    match[8]!
  );
}

type Scope = TransformationResult['evidence']['owner'];
function sourceSlice(documents: readonly SourceDocument[], owner: Scope) {
  const source = documents.find((item) => item.name === owner?.unit);
  if (!source) throw new Error('The selected connection has no source unit.');
  const bytes = new TextEncoder().encode(source.text);
  return (start: number, end: number) =>
    new TextDecoder('utf-8', { fatal: true }).decode(
      bytes.subarray(start, end),
    );
}

export function connectionReplacement(
  documents: readonly SourceDocument[],
  owner: Scope,
  command: ConnectionEdit,
) {
  if (!owner) throw new Error('The selected connection has no source extent.');
  return replacement(
    sourceSlice(documents, owner)(owner.start, owner.end),
    command,
  );
}

export function declaration({ name, from, to }: Connection) {
  return `connection ${name} connect ${from.usage}.${from.port} to ${to.usage}.${to.port};`;
}

export function verifyConnectionSplice(
  documents: readonly SourceDocument[],
  evidence: TransformationResult['evidence'],
  command: ConnectionEdit,
  origin: SourceLocation,
) {
  const { owner, splices } = evidence;
  const [edit] = splices;
  if (
    !owner ||
    !edit ||
    splices.length !== 1 ||
    owner.id !== command.owner + '::' + command.name ||
    owner.unit !== origin.file ||
    edit.unit !== origin.file ||
    owner.start !== origin.offset ||
    owner.end !== origin.offset + origin.length
  )
    throw new Error(
      'Connection edit evidence does not match the selected declaration.',
    );
  const slice = sourceSlice(documents, owner);
  const expected = replacement(slice(owner.start, owner.end), command);
  if (command.change === 'remove') {
    if (
      edit.text !== '' ||
      edit.start > owner.start ||
      edit.end < owner.end ||
      !/^[ \t]*$/.test(slice(edit.start, owner.start)) ||
      !/^[ \t]*(?:\r?\n)?$/.test(slice(owner.end, edit.end))
    )
      throw new Error('Removal would change surrounding source.');
  } else if (
    edit.start !== owner.start ||
    edit.end !== owner.end ||
    edit.text !== expected
  )
    throw new Error('Only the reviewed connection may be replaced.');
}

export function checkConnectionModel(
  before: ModelSnapshot,
  after: ModelSnapshot,
  command: ConnectionEdit,
) {
  const id = command.owner + '::' + command.name;
  const original = before.elements.filter((item) => item.id === id);
  const removed = command.change === 'remove';
  const retained = before.elements.filter((item) => !removed || item.id !== id);
  const current = new Map(after.elements.map((item) => [item.id, item]));
  if (
    original.length !== 1 ||
    original[0]!.kind !== 'connectionUsage' ||
    original[0]!.ownerId !== command.owner ||
    retained.length !== after.elements.length ||
    current.size !== after.elements.length ||
    !retained.every((old) => {
      const item = current.get(old.id);
      return (
        item &&
        old.ownerId === item.ownerId &&
        old.kind === item.kind &&
        old.typeId === item.typeId &&
        old.name === item.name
      );
    })
  )
    throw new Error(
      'The connection edit changed an unexpected declaration or binding.',
    );
}
