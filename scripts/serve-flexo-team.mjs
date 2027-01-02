// Opt-in local team launcher. The config and ledger live outside web assets.
import { createHash, randomBytes } from 'node:crypto';
import { readFile, lstat, realpath } from 'node:fs/promises';
import { join, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recoverPin } from './flexo-pin-commit.mjs';
import { openTeam } from './flexo-team.mjs';
import { createFlexoServer } from './serve-flexo.mjs';

export async function privateDirectory(path) {
  const dir = await realpath(path);
  const info = await lstat(dir);
  if (
    !info.isDirectory() ||
    (process.platform !== 'win32' && (info.mode & 0o077) !== 0)
  )
    throw new Error();
  const build = await realpath(
    fileURLToPath(new URL('../build/', import.meta.url)),
  );
  const rel = relative(build, dir);
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
    throw new Error();
  return dir;
}

export async function launchTeam(config, directory) {
  const root = await privateDirectory(directory);
  const users = JSON.parse(await readFile(join(root, 'users.json'), 'utf8'));
  const database = join(root, 'reviews.sqlite');
  const file = await lstat(database).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (file && (!file.isFile() || file.nlink !== 1)) throw new Error();
  const team = openTeam({
    database,
    users,
    endpoint: config.endpoint,
    ...config.pinTarget,
  });
  try {
    const server = await createFlexoServer({ ...config, team });
    const recovered = await team.recover((ids, binding) =>
      recoverPin(config, ids, binding),
    );
    if (!recovered)
      console.error(
        'No verified successor. Team writes remain blocked. Inspect the branch and review history.',
      );
    server.once('close', team.close);
    return server;
  } catch (error) {
    team.close();
    throw error;
  }
}

if (import.meta.main) {
  const [flag, project, branch, path, ...extra] = process.argv.slice(2);
  if (flag === '--new-key' && process.argv.length === 3) {
    const secret = randomBytes(32).toString('base64url');
    console.log(
      JSON.stringify({
        secret,
        digest: createHash('sha256').update(secret).digest('hex'),
      }),
    );
  } else {
    try {
      if (flag !== '--allow-team-update' || extra.length || !path)
        throw new Error();
      const server = await launchTeam(
        {
          endpoint: process.env.FLEXO_URL,
          token: process.env.FLEXO_TOKEN,
          pinTarget: { project, branch },
          projectUsage: true,
        },
        path,
      );
      server.listen(4182, '127.0.0.1', () =>
        console.log(
          'Team review enabled for one test branch at http://127.0.0.1:4182/app. Confirming creates a commit.',
        ),
      );
    } catch {
      console.error(
        'Cannot open team review. Check --allow-team-update PROJECT BRANCH PRIVATE_DIRECTORY, the account list and server configuration.',
      );
      process.exitCode = 1;
    }
  }
}
