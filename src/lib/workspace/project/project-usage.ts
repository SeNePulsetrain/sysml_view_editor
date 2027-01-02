import Type, { type Static } from 'typebox';
import { Compile } from 'typebox/compile';
import type { ReadonlyData } from '../../contracts/validation.ts';
import {
  SourceDocumentsSchema,
  sourceLimits,
  validateDocuments,
  type SourceDocument,
} from './index.ts';

// Local, materialized inputs for a read-only preview. The caller supplies
// authorized source snapshots and translates server usages into exact pins.
const closed = { additionalProperties: false };
const id = Type.String({
  minLength: 36,
  maxLength: 36,
  pattern: '^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$',
});
const revision = Type.Object({ project: id, commit: id }, closed);
const snapshot = Type.Object(
  {
    ...revision.properties,
    documents: SourceDocumentsSchema,
    usages: Type.Array(revision, { maxItems: sourceLimits.files - 1 }),
  },
  closed,
);
const envelope = Type.Object(
  {
    root: revision,
    projects: Type.Array(Type.Unknown(), {
      minItems: 1,
      maxItems: sourceLimits.files,
    }),
  },
  closed,
);

// Keep invalid source contents out of diagnostics.
const revisionCheck = Compile(revision);
const snapshotCheck = Compile(snapshot);
const envelopeCheck = Compile(envelope);

export type ProjectRevision = ReadonlyData<Static<typeof revision>>;
export type ProjectSnapshot = ReadonlyData<Static<typeof snapshot>>;
type Origin = ProjectRevision & {
  readonly name: string;
  readonly originalName: string;
  readonly role: 'root' | 'library';
};
export interface ResolvedProjectSources {
  readonly documents: readonly SourceDocument[];
  readonly origins: readonly Origin[];
  readonly revisions: readonly ProjectRevision[];
}

function pin({ project, commit }: ProjectRevision): ProjectRevision {
  return Object.freeze({
    project: project.toLowerCase(),
    commit: commit.toLowerCase(),
  });
}

export function readProjectRevision(value: unknown): ProjectRevision {
  if (!revisionCheck.Check(value))
    throw new Error('Expected project and commit UUIDs.');
  return pin(value);
}

function checkCommit(expected: ProjectRevision, actual: ProjectRevision) {
  if (actual.commit !== expected.commit)
    throw new Error(
      'Conflicting commits for project ' + expected.project + '.',
    );
}

function insertUnique<T extends ProjectRevision>(pins: Map<string, T>, ref: T) {
  const prior = pins.get(ref.project);
  if (prior) {
    checkCommit(prior, ref);
    throw new Error('Duplicate project ' + ref.project + '.');
  }
  pins.set(ref.project, ref);
}

function sources(files: readonly SourceDocument[]): readonly SourceDocument[] {
  if (files.length > sourceLimits.files)
    throw new Error('Too many project sources.');
  const names = new Set<string>();
  for (const { name, text } of files) {
    if (text.length > sourceLimits.bytes)
      throw new Error('Project sources exceed 5 MiB.');
    if (
      name.length > 1024 ||
      name.includes(':') ||
      /[\ud800-\udfff]/u.test(name)
    )
      throw new Error('Invalid project source name.');
    const key = name.normalize('NFC').toLowerCase();
    if (names.has(key)) throw new Error('Duplicate project source name.');
    names.add(key);
  }
  return Object.freeze(validateDocuments(files));
}

export function readProjectSnapshot(value: unknown): ProjectSnapshot {
  if (!snapshotCheck.Check(value))
    throw new Error('Invalid project source snapshot.');
  const owner = pin(value);
  const usages = value.usages.map(pin);
  const seen = new Map<string, ProjectRevision>();
  for (const usage of usages) {
    if (usage.project === owner.project)
      throw new Error('Project usage cycle.');
    insertUnique(seen, usage);
  }
  return Object.freeze({
    ...owner,
    documents: sources(value.documents),
    usages: Object.freeze(usages),
  });
}

function indexSnapshots(values: readonly unknown[]) {
  const byId = new Map<string, ProjectSnapshot>();
  let count = 0,
    units = 0;
  for (const value of values) {
    const item = readProjectSnapshot(value);
    insertUnique(byId, item);
    count += item.documents.length;
    if (count > sourceLimits.files)
      throw new Error('Too many project sources.');
    // Bound work before the final UTF-8 byte check across all snapshots.
    for (const source of item.documents) units += source.text.length;
    if (units > sourceLimits.bytes)
      throw new Error('Project sources exceed 5 MiB.');
  }
  return byId;
}

function checkClosure(
  root: ProjectRevision,
  byId: ReadonlyMap<string, ProjectSnapshot>,
) {
  const active = new Set<string>();
  const complete = new Set<string>();
  function visit(ref: ProjectRevision) {
    const item = byId.get(ref.project);
    if (!item)
      throw new Error('Missing sources for project ' + ref.project + '.');
    checkCommit(ref, item);
    if (complete.has(ref.project)) return;
    if (active.has(ref.project)) throw new Error('Project usage cycle.');
    active.add(ref.project);
    for (const usage of item.usages) visit(usage);
    active.delete(ref.project);
    complete.add(ref.project);
  }
  visit(root);
  if (complete.size !== byId.size) throw new Error('Unused project sources.');
}

/** Combine a closed graph for analysis. File order within a snapshot affects sourceDigest. */
export function resolveProjectSources(input: unknown): ResolvedProjectSources {
  if (!envelopeCheck.Check(input)) throw new Error('Invalid project sources.');
  const root = pin(input.root);
  const byId = indexSnapshots(input.projects);
  checkClosure(root, byId);
  const ids = [
    root.project,
    ...Array.from(byId.keys())
      .filter((id) => id !== root.project)
      .sort(),
  ];
  const revisions: ProjectRevision[] = [];
  const documents: SourceDocument[] = [];
  const origins: Origin[] = [];
  for (const id of ids) {
    const item = byId.get(id)!;
    const ref = pin(item);
    const role = id === root.project ? 'root' : 'library';
    const prefix =
      role === 'root' ? '' : 'libraries/' + id + '/' + ref.commit + '/';
    revisions.push(ref);
    for (const file of item.documents) {
      const name = prefix + file.name;
      documents.push({ name, text: file.text });
      origins.push(
        Object.freeze({ ...ref, name, originalName: file.name, role }),
      );
    }
  }
  return Object.freeze({
    documents: sources(documents),
    origins: Object.freeze(origins),
    revisions: Object.freeze(revisions),
  });
}
