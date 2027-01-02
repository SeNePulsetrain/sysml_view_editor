import Type from 'typebox';
import { Compile } from 'typebox/compile';
import { sameSources } from './index.ts';
import {
  readProjectRevision,
  readProjectSnapshot,
  resolveProjectSources,
  type ProjectRevision,
  type ProjectSnapshot,
} from './project-usage.ts';

const request = Compile(
  Type.Object(
    {
      from: Type.Unknown(),
      to: Type.Unknown(),
      simulateRoot: Type.Optional(Type.Boolean()),
    },
    { additionalProperties: false },
  ),
);

type Root =
  | { readonly kind: 'simulation'; readonly base: ProjectRevision }
  | {
      readonly kind: 'snapshots';
      readonly from: ProjectRevision;
      readonly to: ProjectRevision;
    };

type FileChanges = {
  readonly project: string;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
};

export interface LibraryChangePreview {
  readonly from: ProjectRevision;
  readonly to: ProjectRevision;
  readonly root: Root;
  readonly direct: readonly string[];
  readonly indirect: readonly string[];
  readonly files: readonly FileChanges[];
}

function readGraph(input: unknown, target: ProjectRevision) {
  const { revisions } = resolveProjectSources(input);
  const root = revisions[0]!;
  if (root.project === target.project)
    throw new Error('Select a library instead of the root project.');
  // Resolution already checked the complete envelope. Read its individual
  // snapshots again to retain their usage edges and unprefixed filenames.
  const { projects } = input as { projects: unknown[] };
  const byId = new Map<string, ProjectSnapshot>();
  for (const value of projects) {
    const item = readProjectSnapshot(value);
    byId.set(item.project, item);
  }
  if (byId.get(target.project)?.commit !== target.commit)
    throw new Error('The selected library commit is missing.');
  return { root, byId };
}
type Graph = ReturnType<typeof readGraph>;

function consumers({ byId }: Graph, target: string) {
  const direct = new Set<string>();
  const all = new Set<string>();
  function visit(project: string) {
    for (const item of byId.values()) {
      if (!item.usages.some((ref) => ref.project === project)) continue;
      if (project === target) direct.add(item.project);
      if (all.has(item.project)) continue;
      all.add(item.project);
      visit(item.project);
    }
  }
  visit(target);
  return { direct, all };
}

function union(a: Iterable<string>, b: Iterable<string>) {
  return [...new Set([...a, ...b])].sort();
}

function checkRevisions(before: Graph, after: Graph, simulate: boolean) {
  for (const [id, first] of before.byId) {
    const last = after.byId.get(id);
    if (first.commit !== last?.commit) continue;
    if (!sameSources(first.documents, last.documents))
      throw new Error('Source files changed under the same commit.');
    if (simulate && id === before.root.project) continue;
    if (
      first.usages.length !== last.usages.length ||
      first.usages.some(
        (ref) =>
          !last.usages.some(
            (next) =>
              next.project === ref.project && next.commit === ref.commit,
          ),
      )
    )
      throw new Error('Library bindings changed under the same commit.');
  }
}

// The only exception to commit equality is an explicit, hypothetical re-pin
// on the root. Intermediate consumers must still supply their own new versions.
function simulateRoot(before: Graph, after: Graph, allowed: Set<string>): Root {
  const base = before.root;
  if (base.commit !== after.root.commit)
    throw new Error('A simulation requires one root commit.');
  const first = before.byId.get(base.project)!.usages;
  const last = after.byId.get(base.project)!.usages;
  if (first.length !== last.length)
    throw new Error('Simulation requires the same root dependencies.');
  for (const ref of first) {
    const next = last.find((item) => item.project === ref.project);
    if (!next || (next.commit !== ref.commit && !allowed.has(ref.project)))
      throw new Error('Simulation cannot change unrelated root dependencies.');
  }
  return Object.freeze({ kind: 'simulation', base });
}

function texts(item: ProjectSnapshot | undefined) {
  return new Map(item?.documents.map((file) => [file.name, file.text]));
}

function compareFiles(before: Graph, after: Graph): readonly FileChanges[] {
  const files: FileChanges[] = [];
  for (const project of union(before.byId.keys(), after.byId.keys())) {
    const first = texts(before.byId.get(project));
    const last = texts(after.byId.get(project));
    const added: string[] = [],
      removed: string[] = [],
      changed: string[] = [];
    for (const name of union(first.keys(), last.keys())) {
      if (!first.has(name)) added.push(name);
      else if (!last.has(name)) removed.push(name);
      else if (first.get(name) !== last.get(name)) changed.push(name);
    }
    if (added.length || removed.length || changed.length) {
      files.push(
        Object.freeze({
          project,
          added: Object.freeze(added),
          removed: Object.freeze(removed),
          changed: Object.freeze(changed),
        }),
      );
    }
  }
  return Object.freeze(files);
}

/** Compare both supplied source graphs. Direct consumers in either graph
 * take precedence over indirect ones. The file delta covers the entire change.
 */
export function previewLibraryChange(
  previous: unknown,
  proposed: unknown,
  change: unknown,
): LibraryChangePreview {
  if (!request.Check(change))
    throw new Error('Invalid library preview request.');
  const from = readProjectRevision(change.from);
  const to = readProjectRevision(change.to);
  if (from.project !== to.project || from.commit === to.commit)
    throw new Error('Select two distinct commits of one library.');
  const before = readGraph(previous, from);
  const after = readGraph(proposed, to);
  if (before.root.project !== after.root.project)
    throw new Error('The root project changed.');
  checkRevisions(before, after, change.simulateRoot === true);
  const prior = consumers(before, from.project);
  const next = consumers(after, to.project);
  const direct = union(prior.direct, next.direct);
  const indirect = union(prior.all, next.all).filter(
    (id) => !direct.includes(id),
  );
  const root = change.simulateRoot
    ? simulateRoot(
        before,
        after,
        new Set([
          from.project,
          ...[...prior.all].filter((id) => next.all.has(id)),
        ]),
      )
    : Object.freeze({
        kind: 'snapshots' as const,
        from: before.root,
        to: after.root,
      });
  return Object.freeze({
    from,
    to,
    root,
    direct: Object.freeze(direct),
    indirect: Object.freeze(indirect),
    files: compareFiles(before, after),
  });
}
