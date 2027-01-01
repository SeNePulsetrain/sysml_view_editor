// Evaluate complete historical texts in disposable, isolated workspaces.
// Neither preview can modify the active project's sources, views or undo log.
import type { ExplorationResult } from '$lib/workspace/exploration';
import type { ArtifactNode } from '$lib/workspace/views';
import { createBrowserSession } from '../shell/session';
import { parseStructure } from './drawing-source';
import type { HistoryChange } from './flexo-history';

type Member = { name: string; type: string };
function matchesNode(
  node: ArtifactNode,
  kind: HistoryChange['kind'],
  packageName: string,
  member: Member,
) {
  if (node.name !== member.name) return false;
  if (kind === 'definition') return node.kind === 'part def';
  if (kind === 'attribute' || kind === 'value') {
    const value = node.sourceAttribute?.value;
    return (
      node.kind === 'attribute' &&
      node.sourceAttribute?.name === member.name &&
      value?.status === 'available' &&
      value.provenance === 'own' &&
      value.expression === member.type
    );
  }
  return node.kind === 'part' && node.type === packageName + '::' + member.type;
}

function uniqueNode(result: ExplorationResult, id: string) {
  const symbols = result.correspondence.filter(
    (entry) => entry.subject.qualifiedName === id,
  );
  const node = result.artifact?.nodes.find(
    (item) => item.id === symbols[0]?.symbol,
  );
  if (symbols.length !== 1 || !node) throw new Error();
  return node;
}

async function evaluate(
  item: HistoryChange,
  before: boolean,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const text = before ? item.before : item.after;
  const name = before ? item.oldName : item.newName;
  const type = before ? item.oldType : item.newType;
  const scope = parseStructure(text);
  if (!scope) throw new Error();
  const definition = item.kind === 'definition';
  const subject = definition
    ? scope.packageName
    : scope.packageName + '::' + item.owner;
  const documents = [{ name: 'history.sysml', text }];
  const { workspace } = createBrowserSession();
  const stop = () => workspace.dispose();
  signal.addEventListener('abort', stop, { once: true });
  try {
    await workspace.open({
      format: 'sysmlv2-view-project',
      version: 1,
      name: 'History',
      documents,
      drafts: documents,
      presentations: {},
    });
    await workspace.explore(
      definition
        ? { scope: { kind: 'package', subject }, representation: 'tree' }
        : {
            scope: { kind: 'element', subject },
            representation: 'interconnection',
          },
    );
    const { exploration: result } = workspace.snapshot();
    if (!result) throw new Error();
    const owner = uniqueNode(result, subject);
    const view = { ...result, view: '' };
    const qualified = subject + '::' + (name ?? item.newName);
    if (!name) {
      if (
        result.correspondence.some(
          (entry) => entry.subject.qualifiedName === qualified,
        )
      )
        throw new Error();
      return { view, target: owner.id, absent: true, qualified };
    }
    const target = uniqueNode(result, qualified);
    if (
      !type ||
      target.parent !== owner.id ||
      !matchesNode(target, item.kind, scope.packageName, { name, type })
    )
      throw new Error();
    return { view, target: target.id, absent: false, qualified };
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

export async function compareDiagrams(
  item: HistoryChange,
  signal: AbortSignal,
) {
  const before = await evaluate(item, true, signal);
  // Only one semantic worker at once, including large library hydration.
  const after = await evaluate(item, false, signal);
  signal.throwIfAborted();
  return { before, after };
}
