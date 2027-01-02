import Type from 'typebox';
import { Compile } from 'typebox/compile';
import { sourceLimits } from './index.ts';
import {
  resolveProjectSources,
  readProjectSnapshot,
  type ProjectRevision,
} from './project-usage.ts';

const list = Type.Array(Type.Unknown(), {
  minItems: 1,
  maxItems: sourceLimits.files - 1,
});
const check = Compile(
  Type.Object(
    { usages: list, libraries: list },
    { additionalProperties: false },
  ),
);

// The branch snapshot already carries the root notation. Keep a single copy
// on the wire and check the complete graph at both ends of the gateway.
export function resolveFlexoSources(
  data: ProjectRevision & { text: string },
  input: unknown,
) {
  const graph = projectGraph(data, input);
  const result = resolveProjectSources(graph);
  const directLibraries = readProjectSnapshot(graph.projects[0]).usages.map(
    (pin) => pin.project,
  );
  return { ...result, directLibraries: Object.freeze(directLibraries) };
}

export function projectGraph(
  { project, commit, text }: ProjectRevision & { text: string },
  input: unknown,
) {
  if (!check.Check(input)) throw new Error('Invalid project dependencies.');
  const root = { project, commit };
  return {
    root,
    projects: [
      {
        ...root,
        documents: [{ name: 'generated.sysml', text }],
        usages: input.usages,
      },
      ...input.libraries,
    ],
  };
}
