// Opt-in local diagram rendering. Use the same built editor and its actual
// evaluator and layout engine. No network server or model files are needed.
import { readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureEdges } from './flexo-mcp-geometry.mjs';
import { LabError, requireLab } from './flexo-mcp-gateway.mjs';

const origin = 'http://127.0.0.1';
const build = fileURLToPath(new URL('../build/', import.meta.url));
const viewport = { width: 1920, height: 1600 };
const invalid =
  'The editor could not verify the diagram, symbols or saved positions.';
const missing =
  'Rendering requires a local editor build, Playwright and its Chromium browser.';
const crowded =
  'This diagram is too large for a legible preview. Choose a smaller scope.';

async function localFiles() {
  const files = new Map();
  for (const entry of await readdir(build, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set('/' + relative(build, path).split(sep).join('/'), path);
  }
  if (!files.has('/index.html')) throw new Error();
  return files;
}

async function start() {
  try {
    const { chromium } = await import('@playwright/test');
    const files = await localFiles();
    const env = {};
    for (const key of [
      'PATH',
      'SystemRoot',
      'TEMP',
      'TMP',
      'LD_LIBRARY_PATH',
      'FONTCONFIG_FILE',
    ]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const browser = await chromium.launch({ env, timeout: 15000 });
    return { files, browser };
  } catch {
    throw new LabError(missing);
  }
}

// Observe the verified view as it leaves the editor worker. Only data used
// in the diagram is exported. Do not retain source or language server events.
function observe({ view, overview }) {
  const OriginalWorker = window.Worker;
  window.Worker = class extends OriginalWorker {
    constructor(...args) {
      super(...args);
      this.addEventListener('message', (event) => {
        const value = event.data?.value;
        if (
          value?.schemaVersion !== 1 ||
          value.view !== view ||
          value.status !== 'complete' ||
          value.renderStatus !== 'available'
        )
          return;
        const { modelHash, artifact, correspondence } = value;
        const nodes = artifact.nodes.map(({ id, kind, parent }) => ({
          symbol: id,
          kind,
          parent,
          subject: correspondence.find((item) => item.symbol === id)?.subject
            ?.qualifiedName,
        }));
        const edges = artifact.edges.map(
          ({ from, to, kind, label }, index) => ({
            ...(overview ? { id: 'edge-' + index } : {}),
            from,
            to,
            kind,
            label,
          }),
        );
        window.evaluatedView = { modelHash, nodes, edges };
      });
    }
  };
}

async function open(page, files, { view, documents }, presentation) {
  const context = page.context();
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.route('**/*', (route) => {
    const req = route.request(),
      url = new URL(req.url());
    const path = files.get(
      url.pathname === '/app' ? '/index.html' : url.pathname,
    );
    if (req.method() !== 'GET' || url.origin !== origin || !path)
      return route.abort();
    return route.fulfill({ path });
  });
  const bundle = {
    format: 'sysmlv2-view-project',
    version: 1,
    name: 'Layout',
    documents,
    drafts: documents,
    presentations: presentation ? { [view]: presentation } : {},
  };
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.addInitScript(observe, {
    view,
    overview: view.endsWith('::overview') || view.endsWith('::packageOverview'),
  });
  await page.goto(origin + '/app');
  const [dialog] = await Promise.all([
    page.waitForEvent('filechooser'),
    button('Open files or project').click(),
  ]);
  await dialog.setFiles({
    name: 'layout.sysml-project.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(bundle)),
  });
  const pane = page.getByRole('region', { name: 'Diagram', exact: true });
  await pane.locator('.react-flow__node').first().waitFor();
  await button('Fit view').click();
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  return pane;
}

function readScene(pane) {
  const layer = pane.querySelector('.react-flow__viewport');
  const { modelHash, nodes, edges } = window.evaluatedView;
  const elements = Array.from(layer.querySelectorAll('.react-flow__node'));
  const symbols = nodes.map((node) => {
    const element = elements.find((item) => item.dataset.id === node.symbol);
    const { e: x, f: y } = new DOMMatrix(element.style.transform);
    return {
      ...node,
      x,
      y,
      width: element.offsetWidth,
      height: element.offsetHeight,
    };
  });
  const scale = new DOMMatrix(getComputedStyle(layer).transform).a;
  const origin = layer.getBoundingClientRect();
  const bounds = Array.from(
    layer.querySelectorAll(
      '.react-flow__node, .react-flow__edge, .react-flow__edgelabel-renderer > *',
    ),
    (item) => {
      const rect = item.getBoundingClientRect();
      return {
        x: (rect.left - origin.left) / scale,
        y: (rect.top - origin.top) / scale,
        right: (rect.right - origin.left) / scale,
        bottom: (rect.bottom - origin.top) / scale,
      };
    },
  );
  const x = Math.min(...bounds.map((r) => r.x)),
    y = Math.min(...bounds.map((r) => r.y));
  const width = Math.max(...bounds.map((r) => r.right)) - x,
    height = Math.max(...bounds.map((r) => r.bottom)) - y;
  return {
    modelHash,
    symbols,
    edges,
    count: elements.length,
    x,
    y,
    width,
    height,
  };
}

// Frame an unchanged copy of the real diagram layer without toolbars,
// open editors, model selectors, notifications or other app chrome.
function frame(pane, { x, y, width, height, scale, title, subtitle }) {
  const frame = document.createElement('section');
  frame.id = 'view-export';
  frame.style.cssText =
    'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;overflow:hidden;background:#fff;color:#152033';
  frame.style.width = width + 'px';
  frame.style.height = height + 'px';
  const heading = document.createElement('div');
  heading.style.cssText =
    'position:relative;z-index:2;background:#fff;padding:14px 22px 12px;font-weight:600;line-height:24px;font-size:17px;border-bottom:1px solid #dfe4ec';
  heading.textContent = title;
  const info = document.createElement('div');
  info.style.cssText =
    'font-size:13px;font-weight:400;line-height:18px;color:#516276';
  info.textContent = subtitle;
  heading.append(info);
  frame.append(heading);
  const scene = pane.querySelector('.react-flow').cloneNode(false);
  scene.style.cssText =
    'position:absolute;inset:0;pointer-events:none;background:#fafbfd';
  const layer = pane.querySelector('.react-flow__viewport').cloneNode(true);
  layer.style.transform =
    'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')';
  scene.append(layer);
  frame.append(scene);
  document.body.append(frame);
}

function verified(scene, presentation) {
  const { symbols, modelHash, count } = scene;
  requireLab(
    count === symbols.length &&
      count > 0 &&
      count <= 256 &&
      /^[a-f0-9]{64}$/.test(modelHash),
    invalid,
  );
  const positions = {};
  if (presentation)
    requireLab(
      modelHash === presentation.modelHash &&
        Object.keys(presentation.positions).length === count,
      invalid,
    );
  for (const node of symbols) {
    const { symbol, x, y, width, height } = node;
    requireLab(
      /^n\d{1,6}$/.test(symbol) &&
        !Object.hasOwn(positions, symbol) &&
        node.subject &&
        width > 0 &&
        height > 0,
      invalid,
    );
    requireLab(Number.isFinite(x) && Number.isFinite(y), invalid);
    if (presentation) {
      const point = presentation.positions[symbol];
      requireLab(
        point && Math.abs(x - point.x) < 0.001 && Math.abs(y - point.y) < 0.001,
        invalid,
      );
    }
    positions[symbol] = { x, y };
  }
  return positions;
}

// Measure in the standard editor viewport. Only the frozen PNG frame can
// change aspect ratio, within the original pixel budget and a 4K side cap.
function previewScale(scene, kind, titleWidth) {
  const ordinary = Math.min(
    1,
    (viewport.width - 52) / scene.width,
    (viewport.height - 120) / scene.height,
  );
  if (kind === 'overview' || kind === 'package') {
    for (
      let percent = 100;
      percent >= 40 && percent / 100 > ordinary;
      percent--
    ) {
      const scale = percent / 100;
      const width = Math.max(titleWidth, Math.ceil(scene.width * scale) + 48);
      const height = Math.ceil(scene.height * scale) + 116;
      if (
        width <= 4096 &&
        height <= 4096 &&
        width * height <= viewport.width * viewport.height
      )
        return scale;
    }
  }
  return ordinary;
}

export function crop(scene, { owner, kind, label }) {
  const title = owner;
  const subtitle = [kind, label, scene.count + ' symbols'].join('  ·  ');
  requireLab(
    [scene.width, scene.height].every(
      (size) => Number.isFinite(size) && size > 0,
    ),
    crowded,
  );
  const titleWidth = Math.max(360, 22 * title.length + 48);
  const scale = previewScale(scene, kind, titleWidth);
  requireLab(Number.isFinite(scale) && scale >= 0.4, crowded);
  const width = Math.max(titleWidth, Math.ceil(scene.width * scale) + 48);
  const height = Math.ceil(scene.height * scale) + 116;
  const x = (width - scene.width * scale) / 2 - scene.x * scale;
  const y = 92 - scene.y * scale;
  return { x, y, width, height, scale, title, subtitle };
}

export async function renderView(definition, presentation, labels, signal) {
  signal.throwIfAborted();
  const { browser, files } = await start();
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
  const close = () => void browser.close().catch(() => {});
  lifetime.addEventListener('abort', close, { once: true });
  try {
    lifetime.throwIfAborted();
    const page = await browser.newPage({
      viewport,
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(22000);
    const pane = await open(page, files, definition, presentation);
    const scene = await pane.evaluate(readScene);
    const geometry =
      labels.kind === 'overview' || labels.kind === 'package'
        ? await pane.evaluate(measureEdges)
        : undefined;
    const positions = verified(scene, presentation);
    const { symbols, edges, modelHash } = scene;
    const bounds = crop(scene, labels);
    await pane.evaluate(frame, bounds);
    if (bounds.width > viewport.width || bounds.height > viewport.height)
      await page.setViewportSize({
        width: bounds.width,
        height: bounds.height,
      });
    const png = await page
      .locator('#view-export')
      .screenshot({ animations: 'disabled', type: 'png' });
    requireLab(png.length < 1024 * 1024, crowded);
    lifetime.throwIfAborted();
    return {
      symbols,
      edges,
      modelHash,
      positions,
      png,
      geometry,
      previewScale: bounds.scale,
    };
  } catch (error) {
    if (error instanceof LabError) throw error;
    throw new LabError(invalid);
  } finally {
    lifetime.removeEventListener('abort', close);
    await browser.close();
  }
}
