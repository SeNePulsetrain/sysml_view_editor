// Locate an exact element UUID in verified element pages. A match records
// where the server returned the row, not a claim about name resolution.
import { typingIndex } from './flexo-library-typing.mjs';
import Type from 'typebox';
import { Compile } from 'typebox/compile';
import { sourceLimits } from '../src/lib/workspace/project/index.ts';
import { readBranchHead } from './flexo-reader.mjs';
import { checkoutWithLibraries } from './flexo-project-usage.mjs';
import { uuid } from './flexo-mcp-gateway.mjs';

const closed = { additionalProperties: false };
const maxItems = sourceLimits.files;
const revision = Type.Object({ project: uuid, commit: uuid }, closed);
const path = Type.Array(revision, { minItems: 1, maxItems });
const response = Compile(
  Type.Object(
    {
      root: revision,
      element: uuid,
      checked: Type.Integer({ minimum: 2, maximum: maxItems }),
      paths: Type.Array(path, { maxItems }),
      typing: Type.Optional(Type.Object({ element: uuid, path }, closed)),
    },
    closed,
  ),
);

function requireLocation(value) {
  if (!value) throw new Error('Unverified element location.');
}

export function readLocations(data, request) {
  const [project, , base, element] = request.map((s) => s.toLowerCase());
  const typed = request.length === 5 && request[4] === 'typing';
  requireLocation((request.length === 4 || typed) && response.Check(data));
  requireLocation(typed === Boolean(data.typing));
  if (typed) {
    requireLocation(
      data.paths.length === 1 &&
        data.paths[0].length === 1 &&
        data.typing.path.length >= 2 &&
        data.typing.element === data.typing.element.toLowerCase() &&
        data.typing.element !== element,
    );
  }
  requireLocation(
    data.root.project === project &&
      data.root.commit === base &&
      data.element === element,
  );
  const seen = new Map();
  const matches = new Set();
  for (const route of typed ? [...data.paths, data.typing.path] : data.paths) {
    requireLocation(route[0].project === project && route[0].commit === base);
    let parent;
    for (const pin of route) {
      const known = seen.get(pin.project);
      requireLocation(
        pin.project === pin.project.toLowerCase() &&
          pin.commit === pin.commit.toLowerCase(),
      );
      if (known)
        requireLocation(known.parent === parent && known.commit === pin.commit);
      else seen.set(pin.project, { parent, commit: pin.commit });
      parent = pin.project;
    }
    requireLocation(!matches.has(parent));
    matches.add(parent);
  }
  requireLocation(seen.size <= data.checked);
  return data;
}

// Breadth first, with stable sibling order. A diamond costs one visit per
// project, even when many different dependency chains reach the same pin.
function routes(root, dependencies) {
  const outgoing = new Map([[root.project, dependencies.usages]]);
  for (const library of dependencies.libraries)
    outgoing.set(library.project, library.usages);
  const paths = new Map([[root.project, [root]]]);
  for (const [owner, route] of paths) {
    const children = [...outgoing.get(owner)].sort((a, b) =>
      a.project.localeCompare(b.project),
    );
    for (const child of children) {
      if (!paths.has(child.project))
        paths.set(child.project, [...route, child]);
    }
  }
  return paths;
}

export async function locateElement(options, request) {
  const [project, branch, base, element] = request.map((s) => s.toLowerCase());
  const found = new Set();
  const index = request[4] === 'typing' ? typingIndex() : undefined;
  const data = await checkoutWithLibraries(
    options,
    project,
    branch,
    (owner, row) => {
      index?.collect(owner, row);
      if (row['@id'].toLowerCase() === element) found.add(owner);
    },
  );
  requireLocation(data.dependencies && data.commit.toLowerCase() === base);
  const root = { project, commit: base };
  const graph = routes(root, data.dependencies);
  const paths = Array.from(graph.values()).filter((r) =>
    found.has(r.at(-1).project),
  );
  requireLocation(paths.length === found.size);
  const report = { root, element, checked: graph.size, paths };
  if (index) {
    const target = await index.resolve(data, element);
    report.typing = {
      element: target.element,
      path: graph.get(target.project),
    };
  }
  const latest = await readBranchHead(options, project, branch);
  requireLocation(latest.toLowerCase() === base);
  return readLocations(report, request);
}
