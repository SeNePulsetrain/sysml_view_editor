// Report only version references from the explicitly selected branches.
// A shared library at a different revision is not a consumer of this pin.
import { checkoutWithLibraries } from './flexo-project-usage.mjs';
import { readBranchHead } from './flexo-reader.mjs';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const failed = () =>
  new Error(
    'Cannot verify all selected branches. Check the UUIDs, heads, pinned sources and permissions.',
  );

function selection(args) {
  if (
    !Array.isArray(args) ||
    args.length < 4 ||
    args.length > 18 ||
    args.length % 2 ||
    !Array.from(args).every(
      (value) => typeof value === 'string' && uuid.test(value),
    )
  )
    throw failed();
  const [library, from, ...pairs] = args;
  const targets = [];
  for (let i = 0; i < pairs.length; i += 2) {
    const project = pairs[i],
      branch = pairs[i + 1];
    if (
      project === library ||
      targets.some((t) => t.project === project && t.branch === branch)
    )
      throw failed();
    targets.push({ project, branch });
  }
  return { library, from, targets };
}

function classify(dependencies, library, from) {
  const revision = dependencies?.libraries.find(
    (item) => item.project === library,
  );
  if (!revision) return { relation: 'unused', pin: null };
  const pin = revision.commit;
  if (pin !== from) return { relation: 'other-version', pin };
  const direct = dependencies.usages.some((item) => item.project === library);
  return { relation: direct ? 'direct' : 'indirect', pin };
}

export async function inspectConsumers(options, args) {
  const { library, from, targets } = selection(args);
  try {
    const signal = AbortSignal.any([
      AbortSignal.timeout(600_000),
      ...(options.signal ? [options.signal] : []),
    ]);
    const settings = { ...options, signal };
    const consumers = [];
    for (const { project, branch } of targets) {
      signal.throwIfAborted();
      const { commit: base, dependencies } = await checkoutWithLibraries(
        settings,
        project,
        branch,
      );
      consumers.push({
        project,
        branch,
        base,
        ...classify(dependencies, library, from),
      });
    }
    // This detects an advance during collection. Each row still names an
    // immutable snapshot, since separate branches have no shared read lock.
    for (const { project, branch, base } of consumers) {
      if ((await readBranchHead(settings, project, branch)) !== base)
        throw failed();
    }
    signal.throwIfAborted();
    return { library, from, consumers };
  } catch {
    throw failed();
  }
}

if (import.meta.main) {
  try {
    const report = await inspectConsumers(
      { endpoint: process.env.FLEXO_URL, token: process.env.FLEXO_TOKEN },
      process.argv.slice(2),
    );
    console.log(JSON.stringify(report));
  } catch {
    console.error(failed().message);
    process.exitCode = 1;
  }
}
