// Opt-in local audit for a pinned checkout. Do not send source text,
// credentials or raw parser diagnostics to stdout or stderr.
import {
  readProjectRevision,
  resolveProjectSources,
} from '../src/lib/workspace/project/project-usage.ts';
import { projectGraph } from '../src/lib/workspace/project/flexo-sources.ts';
import { readBranchHead } from './flexo-reader.mjs';
import { checkoutWithLibraries, previewUsage } from './flexo-project-usage.mjs';
async function check(documents) {
  const { prepareLibrary } = await import('./flexo-identity.mjs');
  const { Session } = await import('../static/vendor/sysml-toolkit/sysmlv2.js');
  using library = await prepareLibrary();
  using session = Session.fromSourcesWithPreparedLibrary(
    JSON.stringify(documents),
    library,
  );
  return JSON.parse(session.check());
}

export async function inspectSources(input) {
  const { documents, revisions } = resolveProjectSources(input);
  const diagnostics = await check(documents).catch(() => {
    throw new Error('Cannot parse or check the complete project.');
  });
  if (!Array.isArray(diagnostics)) throw new Error();
  return {
    revisions,
    documents: documents.length,
    clean: diagnostics.length === 0,
    diagnostics: diagnostics.length,
    errors: diagnostics.filter((d) => d.severity === 'error').length,
    warnings: diagnostics.filter((d) => d.severity === 'warning').length,
    references: diagnostics.filter((d) => d.stage === 'referential').length,
  };
}

export async function inspectUsage(options, args) {
  if (args.length !== 3 && args.length !== 6) throw new Error();
  const [project, branch, commit] = args;
  const expected = readProjectRevision({ project, commit });
  const settings = {
    ...options,
    signal: AbortSignal.any([
      AbortSignal.timeout(120_000),
      ...(options.signal ? [options.signal] : []),
    ]),
  };
  const data = await checkoutWithLibraries(settings, project, branch);
  if (data.commit.toLowerCase() !== expected.commit || !data.dependencies)
    throw new Error();
  const report = await analyze(settings, data, args);
  const latest = await readBranchHead(settings, project, branch);
  if (latest !== data.commit)
    throw new Error('The project changed during the library check.');
  return report;
}

async function analyze(settings, data, args) {
  const [, , , library, before, after] = args;
  if (args.length === 3)
    return {
      current: await inspectSources(projectGraph(data, data.dependencies)),
    };
  const { previous, proposed, preview } = await previewUsage(
    settings,
    data,
    { project: library, commit: before },
    { project: library, commit: after },
  );
  return {
    current: await inspectSources(previous),
    preview,
    candidate: await inspectSources(proposed),
  };
}

async function standardInput() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 24 * 1024 * 1024) throw new Error();
    chunks.push(chunk);
  }
  return JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
  );
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    const report =
      args.length === 1 && args[0] === '--offline'
        ? { current: await inspectSources(await standardInput()) }
        : await inspectUsage(
            { token: process.env.FLEXO_TOKEN, endpoint: process.env.FLEXO_URL },
            args,
          );
    console.log(JSON.stringify(report));
    if (!report.current.clean || (report.candidate && !report.candidate.clean))
      process.exitCode = 2;
  } catch {
    console.error(
      'Cannot verify the pinned project. Check permissions, project, branch and commit UUIDs or the offline source graph.',
    );
    process.exitCode = 1;
  }
}
