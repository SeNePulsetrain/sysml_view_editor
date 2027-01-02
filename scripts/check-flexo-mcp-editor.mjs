// Browser regression for the opt-in disposable-project exercise in
// check-flexo-mcp.mjs. Only the editor communicates with the loopback
// gateway in this browser, and no credentials are inherited by Chromium.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';

const action = (page, name) => page.getByRole('button', { name, exact: true });
const save = 'Save to Flexo';
const confirm = 'Confirm value change';
const plot = 'Greenhouse';
const field = (page) =>
  page.getByRole('textbox', { name: 'SysML source', exact: true });
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
const approval = ({ base, review }) => ({ base, review, confirm: true });

async function pageFor(browser, origin, { project, branch }) {
  const page = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(150000);
  await page.context().routeWebSocket('**/*', (socket) => socket.close());
  await page
    .context()
    .route('**/*', (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.abort(),
    );
  await page.goto(origin + '/app');
  await action(page, 'Open from Flexo').click();
  const picker = dialog(page, 'Open from Flexo');
  for (const [name, value] of [
    ['Project', project],
    ['Branch', branch],
  ]) {
    await picker
      .getByRole('combobox', { name, exact: true })
      .selectOption(value);
  }
  return page;
}

async function download(page) {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    action(page, 'Download project').click(),
  ]);
  const bytes = [];
  for await (const part of await file.createReadStream()) bytes.push(part);
  return JSON.parse(Buffer.concat(bytes));
}

async function apply(page, text, staged = false) {
  if (!staged) {
    assert.notEqual((await field(page).innerText()).trim(), text.trim());
    await field(page).press('ControlOrMeta+a');
    await page.keyboard.insertText(text);
    assert.equal((await field(page).innerText()).trim(), text.trim());
  }
  await action(page, 'Apply source').click({ timeout: 45000 });
  const definition = page.getByRole('group', {
    name: 'part def ' + plot,
    exact: true,
  });
  const width = /width = (\d+)/.exec(text)[1];
  const height = /height = (\d+)/.exec(text)[1];
  await definition
    .filter({ hasText: 'width : DataValue = ' + width })
    .filter({ hasText: 'height : DataValue = ' + height })
    .waitFor({ timeout: 60000 });
  const copy = await download(page);
  assert.equal(copy.documents[0].text, text);
  assert.equal(copy.drafts[0].text, text);
}

async function review(page, base) {
  await action(page, save).click();
  const box = dialog(page, save);
  await expect(action(box, confirm)).toBeEnabled({ timeout: 150000 });
  await expect(box).toContainText(base);
}

async function publish(page, read, expected) {
  const response = page.waitForResponse(
    (item) => item.url().endsWith('/flexo-api/commit'),
    { timeout: 480000 },
  );
  await action(page, confirm).click();
  const result = await response;
  assert.equal(result.status(), 200);
  await dialog(page, save).waitFor({ state: 'hidden' });
  const { commit } = await result.json();
  const head = await read('read_model');
  assert.ok(head.commit === commit && head.text === expected);
  await expect(page.getByRole('banner')).toContainText(commit.slice(0, 8));
  return head;
}

async function transfer(page, head, local, combined) {
  await action(page, confirm).click();
  await action(page, 'Compare with Flexo').click();
  const check = page.waitForResponse((item) =>
    item.url().endsWith('/flexo-api/transfer/check'),
  );
  await action(page, 'Check transfer').click();
  const result = await check;
  assert.equal(result.status(), 200, 'reviewed transfer on the same gateway');
  const data = await result.json();
  assert.ok(
    data.commit === head.commit &&
      data.local === local &&
      data.text === head.text,
  );
  assert.equal(data.transfer.kind, 'independent');
  await action(page, 'Keep my change').click();
  await dialog(page, save).waitFor({ state: 'hidden' });
  const copy = await download(page);
  assert.equal(copy.drafts[0].text, combined);
  await apply(page, combined, true);
  await review(page, head.commit);
}

async function openSource(page, expected) {
  await action(page, 'Open local copy').click();
  await page
    .getByRole('group', { name: 'part def ' + plot, exact: true })
    .waitFor();
  await action(page, 'Show source and model').click();
  const opened = await download(page);
  assert.equal(opened.documents[0].text, expected);
}

async function edit(page, agent, read, start) {
  await openSource(page, start.text);
  console.log(
    'PASS browser and independent MCP clients opened the same source',
  );
  const { commit, text } = start;
  const intent = await agent('review_change', {
    base: commit,
    owner: plot,
    kind: 'value',
    name: 'height',
    value: '13',
  });
  const one = text.replace('width = 8', 'width = 9');
  await apply(page, one);
  await review(page, commit);
  const first = await publish(page, read, one);
  await agent('commit_change', approval(intent), /branch/);
  const fresh = await agent('rebase_change', {
    review: intent.review,
    onto: first.commit,
  });
  assert.equal(fresh.after, one.replace('height = 11', 'height = 13'));
  console.log(
    'PASS browser save invalidated stale MCP approval, fresh review preserved the browser edit',
  );
  const local = one.replace('width = 9', 'width = 10');
  await apply(page, local);
  await review(page, first.commit);
  const second = await agent('commit_change', approval(fresh));
  assert.equal(second.text, fresh.after);
  const combined = local.replace('height = 11', 'height = 13');
  await transfer(page, second, local, combined);
  const third = await publish(page, read, combined);
  assert.notEqual(third.commit, second.commit);
  console.log(
    'PASS stale browser approval refused, verified transfer preserved both edits after a fresh review',
  );
  return { second, third, reversed: local };
}

async function reverse(page, read, { second, third, reversed }) {
  await action(page, 'Version history').click();
  const history = dialog(page, 'Version history');
  await history.getByRole('button', { name: /Greenhouse\.height/ }).click();
  await action(page, 'Prepare reversal').click();
  const copy = await download(page);
  assert.equal(copy.documents[0].text, third.text);
  assert.equal(copy.drafts[0].text, reversed);
  assert.equal((await read('read_model')).commit, third.commit);
  await apply(page, reversed, true);
  await review(page, third.commit);
  const fourth = await publish(page, read, reversed);
  const log = await read('get_history', { base: fourth.commit });
  assert.equal(log.changes.length, 4);
  assert.equal(log.changes[0].parent, third.commit);
  assert.equal(log.changes[1].parent, second.commit);
  assert.equal(log.changes[2].commit, second.commit);
  console.log(
    'PASS browser staged a selective reversal, preserved unrelated edits and appended a fourth commit',
  );
  return fourth;
}

async function beforeReview(page, head) {
  const posts = [];
  page.on('request', (req) => {
    if (req.method() === 'POST') posts.push(new URL(req.url()).pathname);
  });
  const failure = page.waitForResponse((item) =>
    item.url().endsWith('/flexo-api/review'),
  );
  await action(page, save).click();
  assert.equal((await failure).status(), 412);
  await action(page, 'Compare with Flexo').click();
  await action(page, 'Check transfer').click();
  await action(page, 'Keep my change').click();
  await dialog(page, save).waitFor({ state: 'hidden' });
  const staged = await download(page);
  assert.equal(
    staged.drafts[0].text,
    head.text.replace('width = 10', 'width = 12'),
  );
  assert.deepEqual(posts, ['/flexo-api/review']);
  console.log(
    'PASS a change made before the first review was transferred to a draft using current history, with no save',
  );
}

async function sharePackage(browser, origin, agent, read, head) {
  const view = { base: head.commit, owner: 'Clover', kind: 'package' };
  const draft = await agent('review_layout', {
    ...view,
    version: 0,
    moves: [],
    arrange: 'align-package',
  });
  assert.equal(draft.view, 'SharedViews::packageOverview');
  assert.equal(draft.quality.count, 0);
  assert.ok(draft.edges.some((edge) => edge.kind === 'typing'));
  assert.ok(draft.symbols.some((symbol) => symbol.subject === 'Clover::Leaf'));
  const saved = await agent('save_layout', { ...approval(draft), version: 0 });
  assert.equal(saved.version, 1);
  const page = await pageFor(browser, origin, head);
  try {
    const picker = dialog(page, 'Open from Flexo');
    await picker.getByText('Shared views', { exact: true }).click();
    await picker
      .getByRole('combobox', { name: 'Diagram', exact: true })
      .selectOption('package');
    await expect(
      picker.getByRole('status').filter({ hasText: 'Layout 1 of 1' }),
    ).toBeVisible();
    await action(page, 'Open shared view').click();
    const diagram = page.getByRole('region', { name: 'Diagram', exact: true });
    await expect(diagram).toContainText('Greenhouse', { timeout: 150000 });
    await expect(diagram).toContainText('leaf : Clover::Leaf');
    const opened = await download(page);
    assert.deepEqual(opened.presentations[draft.view], {
      positions: draft.positions,
      sourceHash: draft.sourceHash,
      modelHash: draft.modelHash,
    });
    assert.equal(opened.documents[0].text, head.text);
    assert.equal((await read('read_model')).commit, head.commit);
    console.log(
      'PASS package overview and typing edges reviewed over MCP and reopened in the browser without a model change',
    );
  } finally {
    await page.close();
  }
}

async function share(browser, origin, agent, read, head) {
  const view = { base: head.commit, owner: plot, kind: 'structure' };
  const draft = await agent('review_layout', {
    ...view,
    version: 0,
    moves: [],
  });
  assert.equal((await read('read_view', view)).version, 0);
  const saved = await agent('save_layout', { ...approval(draft), version: 0 });
  assert.equal(saved.version, 1);
  const page = await pageFor(browser, origin, head);
  await dialog(page, 'Open from Flexo')
    .getByText('Shared views', { exact: true })
    .click();
  await action(page, 'Open shared view').click();
  const label = page.getByRole('group', {
    name: 'part def Clover::Greenhouse',
    exact: true,
  });
  await label.waitFor();
  const initial = await download(page);
  assert.deepEqual(initial.presentations[draft.view], {
    positions: draft.positions,
    sourceHash: draft.sourceHash,
    modelHash: draft.modelHash,
  });
  assert.equal(initial.documents[0].text, head.text);
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const rect = await label.boundingBox();
  const x = rect.x + 10,
    y = rect.y + 14;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 55, y + 20, { steps: 10 });
  await page.mouse.up();
  const moved = (await download(page)).presentations[draft.view];
  assert.notDeepEqual(moved.positions, draft.positions);
  await action(page, 'Save layout').click();
  await action(page, 'Confirm layout').click();
  await dialog(page, 'Save layout').waitFor({ state: 'hidden' });
  const reopened = await read('read_view', view);
  assert.equal(reopened.version, 2);
  assert.deepEqual(reopened.positions, moved.positions);
  assert.equal((await read('read_model')).commit, head.commit);
  console.log(
    'PASS browser reopened the MCP layout, moved the diagram and saved a layout readable by MCP without model writes',
  );
}

export async function mixedSessions(port, agent, read, commit) {
  const origin = 'http://127.0.0.1:' + port;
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
  const browser = await chromium.launch({ env });
  try {
    const head = await read('read_model');
    assert.equal(head.commit, commit);
    const page = await pageFor(browser, origin, head);
    const versions = await edit(page, agent, read, head);
    const pending = await pageFor(browser, origin, versions.third);
    await openSource(pending, versions.third.text);
    await apply(
      pending,
      versions.third.text.replace('width = 10', 'width = 12'),
    );
    const newest = await reverse(page, read, versions);
    await beforeReview(pending, newest);
    await pending.close();
    await page.close();
    await share(browser, origin, agent, read, newest);
    await sharePackage(browser, origin, agent, read, newest);
    return newest;
  } finally {
    await browser.close();
  }
}
