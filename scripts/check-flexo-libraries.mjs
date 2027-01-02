// Opt-in exercise on a disposable, loopback-only Flexo stack. The only write
// targets are newly created projects with random names. No user model input.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { chromium } from '@playwright/test';
import { branchVersion, uuid } from './flexo-drawing.mjs';
import { listProjects, readCommitInfo, readCommit } from './flexo-reader.mjs';
import { checkoutWithLibraries } from './flexo-project-usage.mjs';
import { inspectUsage } from './inspect-flexo-usage.mjs';
import { verifyUpdate } from './check-flexo-library-update.mjs';
import { createFlexoServer } from './serve-flexo.mjs';

const config = {
  token: process.env.FLEXO_TOKEN,
  endpoint: process.env.FLEXO_URL,
  projectUsage: true,
};
const shapes = 'package Shapes { part def Mark; }';
const drawing =
  'package Drawing { private import Shapes::*; part spot : Mark; }';

async function post(path, body, tag) {
  const text = typeof body === 'string';
  const reply = await fetch(new URL(path, config.endpoint), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(45_000),
    headers: {
      Accept: 'application/json',
      Authorization: 'Bearer ' + config.token,
      ...(tag ? { 'If-Match': tag } : {}),
      'Content-Type': text ? 'text/plain' : 'application/json',
    },
    body: text ? body : JSON.stringify(body),
  });
  if (tag && (reply.status === 409 || reply.status === 412)) {
    await reply.body?.cancel();
    throw Object.assign(new Error('Branch changed or busy'), {
      status: reply.status,
    });
  }
  assert.ok(reply.ok, 'Unexpected test server status');
  return reply.json();
}

async function create(existing) {
  const name = 'Usage-' + randomUUID();
  const created = await post('/projects', {
    '@type': 'Project',
    name,
    description: 'Disposable pinned library test',
  });
  assert.equal(created.name, name);
  assert.equal(created['@type'], 'Project');
  const project = uuid(created['@id']);
  assert.ok(!existing.has(project.toLowerCase()));
  existing.add(project.toLowerCase());
  const branch = uuid(created.defaultBranch?.['@id']);
  async function guard(expected) {
    const path = '/projects/' + project + '/branches/' + branch;
    const reply = await fetch(new URL(path, config.endpoint), {
      headers: {
        Accept: 'application/json',
        Authorization: 'Bearer ' + config.token,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    assert.equal(reply.status, 200);
    const tag = branchVersion(reply);
    const item = await reply.json();
    assert.equal(item['@id'], branch);
    assert.equal(item.owningProject?.['@id'], project);
    assert.equal(item.head?.['@id'], expected);
    return tag;
  }
  async function commit(body, replace = false, tag) {
    const data = await post(
      '/projects/' +
        project +
        '/commits?branchId=' +
        branch +
        (replace ? '&replace=true' : ''),
      body,
      tag,
    );
    assert.equal(data['@type'], 'Commit');
    assert.equal(data.owningProject?.['@id'], project);
    return uuid(data['@id']);
  }
  return { project, branch, commit, guard };
}

async function verifyReader(port, { project, branch }, expected) {
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import {serveUsageMcp} from './scripts/flexo-usage-mcp.mjs'; await serveUsageMcp(process.argv.slice(1,3),process.stdin,process.stdout,Number(process.argv[3]));",
      project,
      branch,
      String(port),
    ],
    {
      cwd: new URL('../', import.meta.url),
      env: {},
      timeout: 290000,
      windowsHide: true,
    },
  );
  const replies = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  async function call(id, name, args) {
    const params = {
      name,
      arguments: args,
      _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    };
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params }) +
        '\n',
    );
    const reply = JSON.parse((await replies.next()).value);
    assert.equal(reply.id, id);
    assert.ok(!reply.result.isError);
    return reply.result.structuredContent;
  }
  try {
    const { from, to, root } = expected.preview;
    const base = root.base.commit;
    assert.deepEqual(await call(1, 'inspect_project_usage', { base }), {
      current: expected.current,
    });
    assert.deepEqual(
      await call(2, 'preview_library_change', {
        base,
        library: from.project,
        from: from.commit,
        to: to.commit,
      }),
      expected,
    );
    console.log(
      'PASS isolated read-only MCP process reproduced the pinned revisions and library simulation',
    );
  } finally {
    child.stdin.end();
  }
}

async function openBrowser(target, pinned, expected) {
  const server = await createFlexoServer(config);
  const browser = await chromium.launch({
    env: Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith('FLEXO_')),
    ),
  });
  try {
    await new Promise((resolve, reject) =>
      server.once('error', reject).listen(0, '127.0.0.1', resolve),
    );
    await verifyReader(server.address().port, target, expected);
    const page = await browser.newPage();
    const requests = [];
    page.on('request', (req) => {
      if (req.url().includes('/flexo-api/')) requests.push(req);
    });
    await page.goto('http://127.0.0.1:' + server.address().port + '/app');
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button('Open from Flexo').click();
    const dlg = page.getByRole('dialog');
    await dlg
      .getByRole('combobox', { name: 'Project' })
      .selectOption(target.project);
    await dlg
      .getByRole('combobox', { name: 'Branch' })
      .selectOption(target.branch);
    await dlg.getByText('1 pinned library', { exact: true }).click();
    await dlg.getByText(pinned, { exact: true }).waitFor();
    const candidate = dlg.getByRole('textbox', {
      name: 'Candidate commit UUID',
    });
    await candidate.fill(expected.preview.to.commit);
    await button('Compare commits').click();
    await dlg
      .getByText('Review candidate diagnostics', { exact: true })
      .waitFor({ timeout: 130000 });
    await dlg.getByRole('row', { name: 'Reference issues 0 1' }).waitFor();
    await button('Open local copy').click();
    const row = page.getByTitle('Drawing::spot', { exact: true });
    await button('Expand all model elements').waitFor();
    if (!(await row.isVisible()))
      await button('Expand all model elements').click();
    await row.click();
    await button('Inspect selection').click();
    await page
      .getByRole('complementary', { name: 'Properties' })
      .getByText('Shapes::Mark', { exact: true })
      .waitFor();
    assert.equal(requests.length, 4);
    assert.ok(
      requests.every((r) => !r.headers().authorization && r.method() === 'GET'),
    );
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
}

async function racePins({ consumer, library, preview, bind, first, extended }) {
  const alternate = await library.commit(
    'package Shapes { part def Mark; part def Box; }',
    true,
  );
  const review = await preview(alternate);
  assert.ok(review.current.clean && review.candidate.clean);
  const branches = await Promise.all([
    consumer.guard(first),
    consumer.guard(first),
  ]);
  assert.equal(branches[0], branches[1]);
  const pins = [extended, alternate];
  const results = await Promise.allSettled(
    pins.map((pin, index) => bind(pin, branches[index])),
  );
  const won = results.findIndex((r) => r.status === 'fulfilled');
  assert.ok(won >= 0);
  const lost = results[1 - won];
  assert.equal(lost.status, 'rejected');
  assert.ok([409, 412].includes(lost.reason.status));
  const second = results[won].value;
  assert.notEqual(await consumer.guard(second), branches[0]);
  console.log(
    'PASS competing pins, one winner and one HTTP ' +
      lost.reason.status +
      ' rejection',
  );
  return { second, selected: pins[won] };
}

function binding(consumer, library, id = randomUUID()) {
  return (pin, tag) =>
    consumer.commit(
      {
        '@type': 'Commit',
        description: 'Select a library version',
        change: [
          {
            '@type': 'DataVersion',
            identity: { '@id': id },
            payload: {
              '@type': 'ProjectUsage',
              usedProject: { '@id': library.project },
              usedCommit: { '@id': pin },
            },
          },
        ],
      },
      false,
      tag,
    );
}

async function verifyConsumers(existing, library, original, consumer, first) {
  const { inspectConsumers } = await import('./inspect-flexo-consumers.mjs');
  const indirect = await create(existing);
  const other = await create(existing);
  const unused = await create(existing);
  const latest = await library.commit(
    'package Shapes { part def Mark; part def Star; }',
    true,
  );
  async function attach(source, owner, target, pin) {
    const initial = await owner.commit(source);
    return binding(owner, target)(pin, await owner.guard(initial));
  }
  const through = await attach(
    'package Collection {}',
    indirect,
    consumer,
    first,
  );
  const different = await attach(drawing, other, library, latest);
  const separate = await unused.commit('package Separate {}');
  const expected = [
    [consumer, first, 'direct', original],
    [indirect, through, 'indirect', original],
    [other, different, 'other-version', latest],
    [unused, separate, 'unused', null],
  ];
  const args = expected.flatMap(([entry]) => [entry.project, entry.branch]);
  const result = await inspectConsumers(config, [
    library.project,
    original,
    ...args,
  ]);
  assert.deepEqual(result, {
    library: library.project,
    from: original,
    consumers: expected.map(([{ project, branch }, base, relation, pin]) => ({
      project,
      branch,
      base,
      relation,
      pin,
    })),
  });
  for (const [entry, head] of expected) await entry.guard(head);
  console.log(
    'PASS four selected branches distinguished direct and indirect usage, a different version and an unrelated project without changing any head',
  );
}

async function exercise(mode) {
  const race = mode !== '';
  const update = mode === '--race --review-update';
  const proposals = mode === '--race --proposals';
  // listProjects performs the reader's credential and loopback checks before any writes.
  assert.ok(config.endpoint);
  const existing = new Set(
    (await listProjects(config)).map((p) => p.id.toLowerCase()),
  );
  const library = await create(existing);
  const consumer = await create(existing);
  const original = await library.commit(shapes);
  const initial = await consumer.commit(drawing);
  const id = randomUUID();
  const bind = binding(consumer, library, id);
  const first = await bind(
    original,
    race ? await consumer.guard(initial) : undefined,
  );
  if (mode === '--consumers')
    return verifyConsumers(existing, library, original, consumer, first);
  if (mode === '--team') {
    const { checkTeam } = await import('./check-flexo-team.mjs');
    return checkTeam(config, consumer, library, {
      base: first,
      from: original,
      usage: id,
    });
  }
  const { project, branch } = consumer;
  const checkout = () => checkoutWithLibraries(config, project, branch);
  const current = await checkout();
  assert.equal(current.dependencies.libraries[0].commit, original);
  assert.equal(current.dependencies.libraries[0].project, library.project);
  assert.ok(
    current.text.includes('import Shapes::*') &&
      !current.text.includes('part def Mark'),
  );
  console.log('PASS pinned notation, binding and separate projects');
  // Replace only the generated library in this disposable exercise. The
  // consumer keeps one usage ID throughout and never uses replace.
  const broken = await library.commit(
    'package Shapes { part def Ring; }',
    true,
  );
  if (proposals) {
    const { checkProposals } = await import('./check-flexo-proposals.mjs');
    return checkProposals(config, consumer, library, {
      base: first,
      from: original,
      broken,
      usage: id,
    });
  }
  const preview = (pin) =>
    inspectUsage(config, [
      project,
      branch,
      first,
      library.project,
      original,
      pin,
    ]);
  const rejected = await preview(broken);
  assert.ok(
    rejected.current.clean &&
      !rejected.candidate.clean &&
      rejected.candidate.references === 1,
  );
  assert.equal(rejected.preview.root.kind, 'simulation');
  assert.deepEqual(rejected.preview.direct, [project]);
  assert.deepEqual(await checkout(), current);
  await openBrowser(consumer, original, rejected);
  console.log(
    'PASS broken upgrade detected and original type resolved in Chromium',
  );
  const extended = await library.commit(
    'package Shapes { part def Mark; part def Ring; }',
    true,
  );
  const approved = await preview(extended);
  assert.ok(approved.current.clean && approved.candidate.clean);
  const { second, selected } = race
    ? await racePins({ consumer, library, preview, bind, first, extended })
    : { second: await bind(extended), selected: extended };
  const upgraded = (await checkout()).dependencies.libraries[0];
  assert.equal(upgraded.commit, selected);
  assert.ok(
    upgraded.documents[0].text.includes(
      selected === extended ? 'part def Ring' : 'part def Box',
    ),
  );
  const restored = await bind(
    original,
    race ? await consumer.guard(second) : undefined,
  );
  assert.deepEqual(await checkout(), { ...current, commit: restored });
  const start = await readCommit(config, project, initial);
  for (const [commit, prior, pin] of [
    [first, initial, original],
    [second, first, selected],
    [restored, second, original],
  ]) {
    const info = await readCommitInfo(config, project, commit);
    assert.equal(info.previousCommit?.['@id'], prior);
    const version = await readCommit(config, project, commit);
    assert.equal(version.text, start.text);
    assert.deepEqual(
      version.elements.filter((e) => e['@id'] !== id),
      start.elements,
    );
    const usage = version.elements.find((e) => e['@id'] === id);
    assert.equal(usage.usedCommit['@id'], pin);
    assert.equal(usage.usedProject['@id'], library.project);
  }
  console.log(
    'PASS compatible upgrade and compensating commit with one usage ID and unchanged consumer elements',
  );
  if (update)
    await verifyUpdate(
      config,
      consumer,
      {
        project,
        branch,
        base: restored,
        library: library.project,
        from: original,
        to: extended,
      },
      broken,
      id,
    );
}

if (import.meta.main) {
  const [flag, ...args] = process.argv.slice(2);
  const mode = args.join(' ');
  if (
    flag !== '--create-synthetic-projects' ||
    ![
      '',
      '--race',
      '--race --review-update',
      '--race --proposals',
      '--consumers',
      '--team',
    ].includes(mode) ||
    args.some((value) => !value || value.includes(' '))
  ) {
    console.error(
      'Requires a disposable Flexo stack, FLEXO_URL, FLEXO_TOKEN and --create-synthetic-projects [--team | --consumers | --race [--review-update|--proposals]].',
    );
    process.exitCode = 1;
  } else {
    try {
      await exercise(mode);
    } catch (error) {
      const location = error?.stack?.match(
        /(check-flexo-[\w-]+\.mjs:\d+):/,
      )?.[1];
      console.error(
        'Library verification failed' +
          (location ? ' at ' + location : '') +
          '. Check the isolated stack and engine build.',
      );
      process.exitCode = 1;
    }
  }
}
