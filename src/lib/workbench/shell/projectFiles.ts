import type { Workspace } from '$lib/workspace/createWorkspace';
import { resolveProjectSources } from '$lib/workspace/project/project-usage';
import { readProject, type ProjectBundle } from '$lib/workspace/persistence';

export function createLocalProject(projectName: string): ProjectBundle {
  const normalized =
      projectName.trim().replace(/[^A-Za-z0-9_]/g, '') || 'Model',
    name = /^[A-Za-z_]/.test(normalized) ? normalized : 'Model' + normalized;
  const documents = [{ name: 'model.sysml', text: `package ${name} {\n\n}\n` }];
  return {
    format: 'sysmlv2-view-project',
    version: 1,
    name: projectName.trim() || 'My project',
    documents,
    drafts: documents,
    presentations: {},
  };
}

const graphSuffix = '.sysml-sources.json';
async function readSources(file: File) {
  try {
    if (file.size > 24 * 1024 * 1024) throw new Error();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(
      await file.arrayBuffer(),
    );
    const { documents } = resolveProjectSources(JSON.parse(text));
    const name =
      file.name.slice(0, -graphSuffix.length).trim().slice(0, 120) ||
      'Local copy';
    return sourceProject(name, documents);
  } catch {
    throw new Error(
      'Cannot open this source graph. Check UTF-8, source limits and pinned projects.',
    );
  }
}

export async function readProjectFiles(
  chosen: readonly File[],
): Promise<ProjectBundle> {
  if (chosen.some((file) => file.name.endsWith(graphSuffix))) {
    if (chosen.length !== 1)
      throw new Error('Open one source graph at a time.');
    return readSources(chosen[0]!);
  }
  if (chosen.length === 1 && chosen[0]!.name.endsWith('.json'))
    return readProject(await chosen[0]!.text());
  const documents = await Promise.all(
    chosen.map(async (item) => ({
      name: item.webkitRelativePath || item.name,
      text: await item.text(),
    })),
  );
  return sourceProject(chosen[0]!.name.replace(/\.sysml$/, ''), documents);
}

export function sourceProject(
  name: string,
  documents: ProjectBundle['documents'],
): ProjectBundle {
  return {
    format: 'sysmlv2-view-project',
    version: 1,
    name,
    documents,
    drafts: documents,
    presentations: {},
  };
}

export function downloadProject(session: Workspace) {
  const serialized = session.serialize(),
    url = URL.createObjectURL(
      new Blob([serialized], { type: 'application/json' }),
    ),
    link = document.createElement('a');
  link.href = url;
  link.download =
    (session.snapshot().project?.name.replace(/[^A-Za-z0-9_-]/g, '-') ||
      'model') + '.sysml-project.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  session.markSaved(serialized);
}
