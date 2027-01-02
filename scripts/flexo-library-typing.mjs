// A toolkit Element handle belongs to one session. Match the declaration
// back to the server by its verified source unit, metaclass and unique
// qualified name. Never substitute a toolkit-generated UUID for a Flexo ID.
import { resolveFlexoSources } from '../src/lib/workspace/project/flexo-sources.ts';
import { sourceLimits } from '../src/lib/workspace/project/index.ts';

function requireType(ok) {
  if (!ok) throw new Error('Cannot verify a unique imported part type.');
}

export function typingIndex() {
  const identities = new Map();
  const names = new Map();
  let bytes = 0,
    rows = 0;
  function collect(project, row) {
    requireType(++rows <= 50000);
    const id = row['@id'].toLowerCase();
    const kind = row['@type'];
    const qualified = row.qualifiedName;
    const name = row.declaredName;
    let entry = null;
    if (
      (kind === 'PartUsage' || kind === 'PartDefinition') &&
      typeof qualified === 'string' &&
      qualified
    ) {
      requireType(typeof name === 'string' && name);
      bytes += Buffer.byteLength(qualified) + Buffer.byteLength(name);
      requireType(bytes <= sourceLimits.bytes);
      entry = { id, kind, qualified, name, project };
      names.set(qualified, names.has(qualified) ? null : entry);
    }
    identities.set(id, identities.has(id) ? null : entry);
  }
  function lookup(session, units, handle, kind) {
    requireType(
      handle &&
        session.metaclass(handle) === kind &&
        !session.isLibraryElement(handle),
    );
    const key = session.qualifiedName(handle);
    const entry = names.get(key);
    requireType(
      entry &&
        entry.kind === kind &&
        entry.name === session.name(handle) &&
        identities.get(entry.id) === entry,
    );
    const site = JSON.parse(session.declarationSite(handle));
    requireType(
      site &&
        Number.isInteger(site.unit) &&
        units.get(site.unit) === entry.project,
    );
    return entry;
  }
  async function resolve(data, id) {
    const source = identities.get(id);
    requireType(
      source &&
        source.project === data.project &&
        source.kind === 'PartUsage' &&
        names.get(source.qualified) === source,
    );
    const { documents, origins } = resolveFlexoSources(data, data.dependencies);
    const { prepareLibrary } = await import('./flexo-identity.mjs');
    const { Session } =
      await import('../static/vendor/sysml-toolkit/sysmlv2.js');
    using library = await prepareLibrary();
    using session = Session.fromSourcesWithPreparedLibrary(
      JSON.stringify(documents),
      library,
    );
    const diagnostics = JSON.parse(session.check());
    requireType(Array.isArray(diagnostics) && diagnostics.length === 0);
    const units = new Map();
    for (const { unit, name, text } of JSON.parse(session.units())) {
      const index = documents.findIndex(
        (doc) => doc.name === name && doc.text === text,
      );
      requireType(index >= 0 && !units.has(unit));
      units.set(unit, origins[index].project);
    }
    requireType(units.size === documents.length);
    using usage = session.resolve(source.qualified);
    requireType(lookup(session, units, usage, 'PartUsage') === source);
    const targets = session.typings(usage);
    try {
      requireType(targets.length === 1);
      const target = lookup(session, units, targets[0], 'PartDefinition');
      requireType(target.project !== data.project);
      return { element: target.id, project: target.project };
    } finally {
      for (const handle of targets) handle.free();
    }
  }
  return { collect, resolve };
}
