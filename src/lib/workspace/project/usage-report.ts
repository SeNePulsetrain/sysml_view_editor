import Type, { type Static } from 'typebox';
import { Compile } from 'typebox/compile';
import { sourceLimits } from './index.ts';
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const id = Type.String({ pattern: uuid.source, maxLength: 36 });
const closed = { additionalProperties: false };
const revision = Type.Object({ project: id, commit: id }, closed);
const count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const maxItems = sourceLimits.files;
const analysis = Type.Object(
  {
    revisions: Type.Array(revision, { minItems: 2, maxItems }),
    documents: count,
    clean: Type.Boolean(),
    diagnostics: count,
    errors: count,
    warnings: count,
    references: count,
  },
  closed,
);
const names = Type.Array(Type.Literal('generated.sysml'), { maxItems: 1 });
const files = Type.Object(
  { project: id, added: names, removed: names, changed: names },
  closed,
);
const consumers = Type.Array(id, { maxItems: 2 * maxItems, uniqueItems: true });
const preview = Type.Object(
  {
    from: revision,
    to: revision,
    root: Type.Object(
      { kind: Type.Literal('simulation'), base: revision },
      closed,
    ),
    direct: consumers,
    indirect: consumers,
    files: Type.Array(files, { maxItems: 2 * maxItems }),
  },
  closed,
);
const singleSchema = Type.Object({ current: analysis }, closed);
const pairSchema = Type.Object(
  { current: analysis, candidate: analysis, preview },
  closed,
);
const single = Compile(singleSchema);
const pair = Compile(pairSchema);
type UsageReport = Static<typeof singleSchema> | Static<typeof pairSchema>;

function requireReport(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid library report.');
}

function verify(
  {
    revisions,
    documents,
    clean,
    diagnostics,
    errors,
    warnings,
    references,
  }: Static<typeof analysis>,
  root: string,
  commit: string,
) {
  const first = revisions[0]!;
  const projects = new Map(revisions.map((r) => [r.project, r.commit]));
  requireReport(
    first.project === root &&
      first.commit === commit &&
      projects.size === revisions.length &&
      documents === revisions.length &&
      clean === (diagnostics === 0) &&
      errors + warnings <= diagnostics &&
      references <= diagnostics,
  );
  return projects;
}

function verifyChanges(
  change: Static<typeof preview>,
  before: Map<string, string>,
  after: Map<string, string>,
) {
  const affected = [...change.direct, ...change.indirect];
  requireReport(
    affected.includes(change.root.base.project) &&
      new Set(affected).size === affected.length &&
      affected.every(
        (key) =>
          key !== change.from.project && (before.has(key) || after.has(key)),
      ),
  );
  const accounted = new Set<string>();
  for (const { project, added, removed, changed } of change.files) {
    requireReport(
      !accounted.has(project) && before.get(project) !== after.get(project),
    );
    requireReport(
      added.length === Number(!before.has(project)) &&
        removed.length === Number(!after.has(project)) &&
        changed.length === Number(before.has(project) && after.has(project)),
    );
    accounted.add(project);
  }
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    if (before.has(key) !== after.has(key)) requireReport(accounted.has(key));
  }
}

// The report comes from the network and can be passed to another client.
// Accept only counts, exact UUIDs and the one generated file per revision.
export function readUsageReport(
  data: unknown,
  request: readonly string[],
): UsageReport {
  requireReport(
    request.every(
      (item) =>
        typeof item === 'string' && item.length === 36 && uuid.test(item),
    ),
  );
  const [project, , base, library, oldPin, nextPin] = request.map((id) =>
    id.toLowerCase(),
  );
  requireReport(project && base);
  if (request.length === 3) {
    requireReport(single.Check(data));
    verify(data.current, project, base);
    return data;
  }
  requireReport(
    request.length === 6 &&
      library &&
      library !== project &&
      oldPin !== nextPin &&
      pair.Check(data),
  );
  const before = verify(data.current, project, base);
  const after = verify(data.candidate, project, base);
  const { root, from, to, direct } = data.preview;
  requireReport(
    root.base.project === project &&
      root.base.commit === base &&
      direct.includes(project) &&
      from.project === library &&
      to.project === library &&
      from.commit === oldPin &&
      to.commit === nextPin &&
      before.get(library) === oldPin &&
      after.get(library) === nextPin,
  );
  verifyChanges(data.preview, before, after);
  return data;
}
