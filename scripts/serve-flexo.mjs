import { BranchBusyError, DrawingError } from './flexo-errors.mjs';
import {
  layoutRoute,
  previousLayout,
  versionedLayout,
} from './flexo-layout.mjs';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { resolve, extname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkout,
  listBranches,
  listProjects,
  FlexoReaderError,
} from './flexo-reader.mjs';

import { checkoutWithLibraries } from './flexo-project-usage.mjs';
import { libraryProposals } from './flexo-pin-proposals.mjs';
import { preparePin } from './flexo-pin-commit.mjs';
import { pinReviews, validatePinTarget } from './flexo-pin-review.mjs';
import { usageInspector, usageRoute } from './flexo-usage-route.mjs';

const host = '127.0.0.1';
const build = fileURLToPath(new URL('../build/', import.meta.url));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.gz': 'application/gzip',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

const compress = promisify(gzip);
function acceptsGzip(header = '') {
  return header.split(',').some((entry) => {
    const match =
      /^gzip(?:\s*;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(
        entry.trim(),
      );
    return match && Number(match[1] ?? 1) > 0;
  });
}

// A browser may start multiple workers with the same large engine. Keep
// at most one compressed representation per allowlisted build path.
function compressedAssets() {
  const entries = new Map();
  return (path, tag, data) => {
    const cached = entries.get(path);
    if (cached?.tag === tag) return cached.value;
    const value = compress(data).catch((error) => {
      if (entries.get(path)?.value === value) entries.delete(path);
      throw error;
    });
    entries.set(path, { tag, value });
    return value;
  };
}

// Keep only the public semantic runtime available to a warm tab. A new
// build must never serve a different engine under an old runtime URL.
async function semanticRuntime(files) {
  const bundle = new Map();
  const version = createHash('sha256');
  for (const name of ['wasm_exec.js', 'sysml-wasm.wasm']) {
    const path = '/vendor/opensysml/' + name;
    if (!files.has(path)) return;
    const data = await readFile(files.get(path));
    version.update(createHash('sha256').update(data).digest());
    bundle.set(name, data);
  }
  const id = version.digest('hex');
  return { id, prefix: '/vendor/opensysml/' + id + '/', bundle };
}

async function sendAsset(path, data, req, res, encode, pinned = false) {
  const extension = extname(path);
  res.setHeader('Content-Type', types[extension] ?? 'application/octet-stream');
  const bundled = path.startsWith('/vendor/') || path.startsWith('/assets/');
  if (bundled && ['.wasm', '.js', '.css', '.gz'].includes(extension)) {
    const tag = 'W/"' + createHash('sha256').update(data).digest('hex') + '"';
    res.setHeader('ETag', tag);
    const worker = /^\/assets\/semantic\.worker-[\w-]{8}\.js$/.test(path);
    res.setHeader(
      'Cache-Control',
      pinned || worker
        ? 'private, max-age=86400, immutable'
        : 'private, no-cache',
    );
    res.setHeader('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === tag) return res.writeHead(304).end();
    if (
      extension !== '.gz' &&
      data.length >= 4096 &&
      acceptsGzip(req.headers['accept-encoding'])
    ) {
      const encoded = await encode(path, tag, data);
      res.setHeader('Content-Encoding', 'gzip');
      return res.end(encoded);
    }
  }
  res.end(data);
}

// Only serve files present in the production build. Never resolve a request path
// against the working directory or expose the developer's environment.
async function assets(directory, imports, team) {
  const files = new Map();
  const encode = compressedAssets();
  for (const entry of await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const file = resolve(entry.parentPath, entry.name);
    files.set('/' + relative(directory, file).split(sep).join('/'), file);
  }
  const html = await readFile(files.get('/index.html'), 'utf8');
  if (!html.includes('<head>')) throw new Error('Missing editor entry point.');
  const runtime = await semanticRuntime(files);
  const marker = runtime
    ? `<meta name="flexo-runtime" content="${runtime.id}">`
    : '';
  const launcher = html.replace(
    '<head>',
    '<head><meta name="flexo-gateway" content="enabled">' +
      marker +
      (team ? '<meta name="flexo-team" content="enabled">' : '') +
      (imports ? '<meta name="flexo-import" content="enabled">' : ''),
  );
  return async (path, req, res) => {
    if (['/', '/app', '/app/', '/index.html'].includes(path)) {
      res.writeHead(200, { 'Content-Type': types['.html'] }).end(launcher);
      return;
    }
    if (runtime && path.startsWith(runtime.prefix)) {
      const data = runtime.bundle.get(path.slice(runtime.prefix.length));
      if (!data) return res.writeHead(404).end();
      return sendAsset(path, data, req, res, encode, true);
    }
    const file = files.get(path);
    if (!file) return res.writeHead(404).end();
    const data = await readFile(file);
    await sendAsset(path, data, req, res, encode);
  };
}

function send(res, status, value) {
  res
    .writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    .end(JSON.stringify(value));
}

async function posted(req, limit = 4096) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw new Error('Review too large');
    chunks.push(chunk);
  }
  return JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
  );
}

const projectActions = new Map([
  ['/flexo-api/review', 'review'],
  ['/flexo-api/preview', 'preview'],
  ['/flexo-api/transfer/check', 'checkTransfer'],
  ['/flexo-api/transfer/accept', 'acceptTransfer'],
]);

async function serveDrawingPost(req, res, config) {
  const { drawings } = config;
  const importer = drawings && config.importer;
  const byProject = projectActions.get(req.url);
  const importAction =
    req.url === '/flexo-api/import/review'
      ? 'review'
      : req.url === '/flexo-api/import/confirm'
        ? 'confirm'
        : undefined;
  if (importAction ? !importer : !byProject && req.url !== '/flexo-api/commit')
    return res.writeHead(405, { Allow: 'GET' }).end();
  if (
    req.headers.origin !== 'http://' + req.headers.host ||
    req.headers['content-type'] !== 'application/json'
  )
    return res.writeHead(403).end();
  const body = await posted(req).catch(() => null);
  if (!body) return send(res, 400, { error: 'Invalid review request.' });
  if (importAction) return send(res, 200, await importer[importAction](body));
  const drawing = drawings
    ? drawings.find((item) =>
        byProject
          ? item.project === body.project
          : item.ownsTicket(body.ticket),
      )
    : config.drawing;
  if (!drawing || (byProject && !drawing[byProject]))
    return send(res, 409, {
      error: 'Unknown drawing or expired review. Reopen the project.',
    });
  const action = byProject ? drawing[byProject] : drawing.confirm;
  return send(res, 200, await action(body));
}

async function serveLayout(req, res, config, route) {
  const { key } = route;
  const drawing = config.drawings?.find(
    (item) => item.project === key.project && item.branch === key.branch,
  );
  if (
    !canShareViews(config, drawing) ||
    (route.prior && (!drawing.history || req.method !== 'GET'))
  )
    return res.writeHead(404).end();
  const writing = req.method === 'POST';
  if (
    writing &&
    (req.headers.origin !== 'http://' + req.headers.host ||
      req.headers['content-type'] !== 'application/json')
  )
    return res.writeHead(403).end();
  const body = writing ? await posted(req, 32768).catch(() => null) : undefined;
  if (writing && (!body || route.version))
    return send(res, 400, { error: 'Invalid layout request.' });
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const snapshot = await checkout(
    { ...config, signal: controller.signal },
    key.project,
    key.branch,
  );
  const text = drawing.editableSource(snapshot);
  if (!text || snapshot.commit !== key.commit)
    throw new DrawingError(
      409,
      'The model changed. Download your project and reopen Shared views.',
    );
  if (route.prior) {
    const history = await drawing.history(controller.signal, 1);
    return send(
      res,
      200,
      await previousLayout(config.viewDirectory, key, text, history),
    );
  }
  return send(
    res,
    200,
    await versionedLayout(config.viewDirectory, route, text, body),
  );
}

function canShareViews(config, drawing) {
  return Boolean(
    config.imports &&
    config.viewDirectory &&
    config.drawings &&
    drawing?.canExtend &&
    drawing.checkTransfer,
  );
}

async function serveProjects(res, config, options) {
  const { drawings } = config;
  const restricted = Boolean(drawings || config.drawing);
  const projects = restricted
    ? (drawings ?? [config.drawing]).map(({ project, name }) => ({
        id: project,
        name,
      }))
    : await listProjects(options);
  if (config.imports && (config.skipped || config.importer?.uncertainImport))
    res.setHeader('X-Flexo-Incomplete', '1');
  return send(res, 200, projects);
}

function pinAccess(req, res, config) {
  const { team } = config;
  const actor = team?.login(req.headers.authorization);
  if (team) {
    if (!actor) return res.writeHead(401).end();
    const writing = req.method === 'POST';
    const proposing =
      writing &&
      ['/flexo-api/library/propose', '/flexo-api/library/rebase'].includes(
        req.url,
      );
    const state = !writing && req.url.startsWith('/flexo-api/library/state?');
    if (actor.role === 'author' ? !proposing && !state : proposing)
      return res.writeHead(403).end();
    const audit =
      /^\/flexo-api\/library\/audit(?:\?(after|before)=([0-9]{1,14}))?$/.exec(
        req.url,
      );
    if (!writing && audit)
      return send(
        res,
        200,
        team.history(actor, Number(audit[2] ?? 0), audit[1] === 'before'),
      );
  }
  return { actor };
}
async function servePinRequest(req, res, config, updates, inspect) {
  const access = pinAccess(req, res, config);
  if (res.writableEnded) return;
  const { actor } = access;
  const { project, branch } = config.pinTarget;
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  if (req.method === 'POST') {
    const action =
      /^\/flexo-api\/library\/(review|confirm|cancel|status|propose|rebase)$/.exec(
        req.url,
      )?.[1];
    if (!action) return res.writeHead(405, { Allow: 'GET' }).end();
    if (
      req.headers.origin !== 'http://' + req.headers.host ||
      req.headers['content-type'] !== 'application/json'
    )
      return res.writeHead(403).end();
    const body = await posted(req).catch(() => null);
    const handle =
      action === 'propose' || action === 'rebase'
        ? updates.inbox
        : updates.approvals;
    return send(res, 200, await handle(action, body, controller.signal, actor));
  }
  if (req.url === '/flexo-api/library/proposals')
    return send(
      res,
      200,
      await updates.inbox('proposals', null, controller.signal),
    );
  if (
    req.url ===
    '/flexo-api/library/state?project=' + project + '&branch=' + branch
  )
    return send(
      res,
      200,
      await updates.inbox('state', null, controller.signal),
    );
  const root = '/flexo-api/projects';
  const branches = root + '/' + project + '/branches';
  if (req.url === root) return send(res, 200, [{ id: project, name: project }]);
  if (req.url === branches)
    return send(res, 200, [{ id: branch, name: branch }]);
  if (req.url === branches + '/' + branch + '/snapshot') {
    const data = await openSnapshot(
      { ...config, signal: controller.signal },
      project,
      branch,
    );
    return send(
      res,
      200,
      data.dependencies ? { ...data, canRepin: true } : data,
    );
  }
  const route = usageRoute(req.url);
  if (route && route[0] === project && route[1] === branch)
    return send(res, 200, await inspect(route, controller.signal));
  return res.writeHead(404).end();
}

async function serveApi(req, res, config, inspect, updates) {
  if (req.headers['x-flexo-client'] !== 'editor')
    return res.writeHead(403).end();
  if (updates) return servePinRequest(req, res, config, updates, inspect);
  const layout = config.viewDirectory && layoutRoute(req.url);
  if (layout) return serveLayout(req, res, config, layout);
  if (req.method === 'POST') return serveDrawingPost(req, res, config);
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const usage = inspect && usageRoute(req.url);
  if (usage) return send(res, 200, await inspect(usage, controller.signal));
  return serveRead(req, res, config, controller);
}

async function serveRead(req, res, config, controller) {
  const { drawings } = config;
  const restricted = Boolean(drawings || config.drawing);
  const options = { ...config, signal: controller.signal };
  if (req.url === '/flexo-api/projects')
    return serveProjects(res, config, options);
  const route =
    /^\/flexo-api\/projects\/([\da-f-]{36})\/branches(?:\/([\da-f-]{36})\/(snapshot|history(?:\?page=([1-9]\d?))?))?$/i.exec(
      req.url,
    );
  if (!route) return res.writeHead(404).end();
  const [, project, branch, resource, page] = route;
  const drawing = drawings
    ? drawings.find((item) => item.project === project)
    : config.drawing;
  if (
    restricted &&
    (!drawing ||
      project !== drawing.project ||
      (branch && branch !== drawing.branch))
  )
    return res.writeHead(404).end();
  if (!branch) {
    const branches = await listBranches(options, project);
    return send(
      res,
      200,
      drawing ? branches.filter((b) => b.id === drawing.branch) : branches,
    );
  }
  if (resource.startsWith('history')) {
    if (!drawing?.history) return res.writeHead(404).end();
    return send(
      res,
      200,
      await drawing.history(controller.signal, Number(page ?? 1)),
    );
  }
  const data = await openSnapshot(options, project, branch);
  return sendSnapshot(res, data, drawing, canShareViews(config, drawing));
}

function openSnapshot(options, project, branch) {
  return options.projectUsage
    ? checkoutWithLibraries(options, project, branch)
    : checkout(options, project, branch);
}

function sendSnapshot(res, data, drawing, share) {
  const update = drawing?.checkpointReview?.(data);
  if (update) {
    const { text, previous, ticket } = update;
    return send(res, 200, { ...data, text, update: { previous, ticket } });
  }
  const editable = drawing?.editableSource(data);
  if (editable !== undefined)
    return send(res, 200, {
      ...data,
      text: editable,
      canRename: true,
      ...(share ? { canShareViews: true } : {}),
      ...(drawing.canAppend ? { canAppend: true, canRetype: true } : {}),
      ...(drawing.canExtend ? { canExtend: true } : {}),
      ...(drawing.history ? { canHistory: true } : {}),
      ...(drawing.checkTransfer && drawing.canExtend
        ? { canResolve: true }
        : {}),
    });
  send(res, 200, data);
}

// The gateway is a local, single-user launcher, not a network proxy.
async function servePage(config, req, res, serveAsset) {
  const path = req.url.split('?')[0];
  if (config.team && ['/', '/app', '/app/', '/index.html'].includes(path)) {
    const actor = config.team.login(req.headers.authorization);
    if (!actor)
      return res
        .writeHead(401, { 'WWW-Authenticate': 'Basic realm="Flexo review"' })
        .end();
    if (actor.role !== 'reviewer') return res.writeHead(403).end();
  }
  await serveAsset(path, req, res);
}

export async function createFlexoServer(config, directory = build) {
  if (
    config.projectUsage &&
    (config.drawing || config.drawings || config.imports)
  )
    throw new Error(
      'Use the read-only library launcher separately from drawing or import sessions.',
    );
  if (!config.token)
    throw new Error('Set FLEXO_TOKEN before starting the local gateway.');
  const pinTarget = validatePinTarget(config);
  if (config.team && !pinTarget)
    throw new Error('Team mode needs a dedicated library branch.');
  if (pinTarget) config = { ...config, pinTarget };
  const inspect = config.projectUsage && usageInspector(config);
  const analyze = pinTarget && usageInspector(config, true);
  const updates = pinTarget && {
    inbox: libraryProposals(config, analyze),
    approvals: pinReviews(pinTarget, {
      team: config.team,
      inspect: analyze,
      prepare(ids, signal) {
        const { token, endpoint, size } = config;
        return preparePin({ token, endpoint, size, signal }, ids);
      },
    }),
  };
  const serveAsset = await assets(
    directory,
    config.imports === true,
    config.team,
  );
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    const authority = host + ':' + req.socket.localPort;
    if (
      req.headers.host !== authority ||
      (req.headers.origin && req.headers.origin !== 'http://' + authority)
    )
      return res.writeHead(403).end();
    if (config.preparing)
      return send(res, 503, { error: 'Preparing the drawing.' });
    if (
      req.method !== 'GET' &&
      !(
        req.method === 'POST' &&
        (updates || config.drawing || config.drawings) &&
        req.url.startsWith('/flexo-api/')
      )
    )
      return res.writeHead(405, { Allow: 'GET' }).end();
    try {
      if (req.url.startsWith('/flexo-api/')) {
        if (
          req.headers['sec-fetch-site'] &&
          req.headers['sec-fetch-site'] !== 'same-origin'
        )
          return res.writeHead(403).end();
        await serveApi(req, res, config, inspect, updates);
      } else {
        await servePage(config, req, res, serveAsset);
      }
    } catch (error) {
      if (res.destroyed) return;
      if (error instanceof BranchBusyError)
        return send(res, error.status, {
          code: 'branch-busy',
          error: error.message,
        });
      if (error instanceof DrawingError)
        return send(res, error.status, { error: error.message });

      send(res, 502, {
        error:
          error instanceof FlexoReaderError
            ? error.message
            : 'Local gateway request failed.',
      });
    }
  });
}

if (import.meta.main) {
  const port = Number(process.env.FLEXO_PORT ?? 4180);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid FLEXO_PORT.');
  const server = await createFlexoServer({
    projectUsage: process.env.FLEXO_PROJECT_USAGE === '1',
    endpoint: process.env.FLEXO_URL,
    token: process.env.FLEXO_TOKEN,
    size: Number(process.env.FLEXO_PAGE_SIZE ?? 100),
  });
  server.listen(port, host, () =>
    console.log(
      `Open http://${host}:${port}/app for a local copy. Stop with Ctrl+C.`,
    ),
  );
}
