// Dedicated opt-in launcher. The regular preview and library MCP stay read-only.
import { createFlexoServer } from './serve-flexo.mjs';

if (import.meta.main) {
  const [flag, project, branch, ...rest] = process.argv.slice(2);
  if (flag !== '--allow-library-update' || !project || !branch || rest.length)
    throw new Error(
      'Expected --allow-library-update PROJECT BRANCH on an isolated conditional Flexo server.',
    );
  const port = Number(process.env.FLEXO_PORT ?? 4182);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid FLEXO_PORT.');
  const server = await createFlexoServer({
    projectUsage: true,
    pinTarget: { project, branch },
    endpoint: process.env.FLEXO_URL,
    token: process.env.FLEXO_TOKEN,
    size: Number(process.env.FLEXO_PAGE_SIZE ?? 100),
  });
  server.listen(port, '127.0.0.1', () =>
    console.log(
      `Library updates enabled for one project and branch at http://127.0.0.1:${port}/app. Confirming creates a Flexo commit. Stop with Ctrl+C.`,
    ),
  );
}
