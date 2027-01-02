import { buffer } from 'node:stream/consumers';
import type { Page } from '@playwright/test';
import {
  test,
  expect,
  waitForLauncher,
  fillSource,
  downloadProject,
  observeExplorations,
} from './support';

const project = '11111111-1111-4111-8111-111111111111';
const branch = '22222222-2222-4222-8222-222222222222';
const seed = '33333333-3333-4333-8333-333333333333';
const first = '44444444-4444-4444-8444-444444444444';
const head = '55555555-5555-4555-8555-555555555555';
const saved = '66666666-6666-4666-8666-666666666666';
const width = '77777777-7777-4777-8777-777777777777';
const apple = '88888888-8888-4888-8888-888888888888';
const ticket = '99999999-9999-4999-8999-999999999999';
const start = `package Orchard {
    part def Plot {
        part apple : Orchard::Tree;
        attribute width = 8;
    }
    part def Tree;
}
`;
const middle = start.replace('width = 8', 'width = 11');
const text = middle.replace('apple', 'maple');
const revert = text.replace('width = 11', 'width = 8');
const item = {
  kind: 'value',
  owner: 'Plot',
  oldName: 'width',
  newName: 'width',
  element: width,
};
const history = {
  project,
  branch,
  commit: head,
  text,
  more: false,
  changes: [
    {
      commit: head,
      parent: first,
      before: middle,
      after: text,
      kind: 'rename',
      owner: 'Plot',
      oldName: 'apple',
      newName: 'maple',
      oldType: 'Tree',
      newType: 'Tree',
      element: apple,
      revertText: middle,
    },
    {
      ...item,
      commit: first,
      parent: seed,
      before: start,
      after: middle,
      oldType: '8',
      newType: '11',
      revertText: revert,
    },
  ],
};

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true });
const dialog = (page: Page) =>
  page.getByRole('dialog', { name: 'Version history' });
const open = async (page: Page) => {
  await expect(button(page, 'Version history')).toHaveCount(1);
  await button(page, 'Version history').click();
  return dialog(page);
};

// Only the transport is controlled. Draft handling, undo and the reopened
// model use the production workspace and both pinned semantic engines.
async function connect(page: Page, imports = false) {
  const posts: unknown[] = [];
  type Payload = Omit<typeof history, 'changes'> & {
    changes: (Omit<
      (typeof history.changes)[number],
      'revertText' | 'oldName' | 'oldType'
    > & {
      oldName: string | null;
      oldType: string | null;
      revertText: string | null;
    })[];
  };
  const state: { head: string; history: Payload; older?: Payload } = {
    head,
    history: structuredClone(history),
  };
  await page.route('**/app', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(
      '<head>',
      '<head><meta name="flexo-gateway" content="enabled">' +
        (imports ? '<meta name="flexo-import" content="enabled">' : ''),
    );
    await route.fulfill({ response, body });
  });
  await page.route('**/flexo-api/**', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    const root = '/flexo-api/projects';
    const branches = root + '/' + project + '/branches';
    expect(url.origin).toBe(new URL(page.url()).origin);
    expect(req.headers()['x-flexo-client']).toBe('editor');
    expect(req.headers().authorization).toBeUndefined();
    if (req.method() === 'GET') {
      if (url.pathname === root)
        return route.fulfill({ json: [{ id: project, name: 'Orchard' }] });
      if (url.pathname === branches)
        return route.fulfill({ json: [{ id: branch, name: 'Initial' }] });
      if (url.pathname === branches + '/' + branch + '/history')
        return route.fulfill({
          json: url.search === '?page=2' ? state.older : state.history,
        });
      expect(url.pathname).toBe(branches + '/' + branch + '/snapshot');
      return route.fulfill({
        json: {
          project,
          branch,
          text: state.head === state.history.commit ? state.history.text : text,
          commit: state.head,
          count: 18,
          pages: 1,
          canRename: true,
          canAppend: true,
          canRetype: true,
          canExtend: true,
          canHistory: true,
          canResolve: true,
        },
      });
    }
    expect(req.method()).toBe('POST');
    posts.push({ path: url.pathname, body: req.postDataJSON() });
    if (url.pathname === '/flexo-api/review')
      return route.fulfill({
        json: {
          project,
          branch,
          ticket,
          commit: head,
          ...item,
          oldType: '11',
          newType: '8',
        },
      });
    expect(url.pathname).toBe('/flexo-api/commit');
    return route.fulfill({ json: { commit: saved } });
  });
  await page.goto('/app');
  await waitForLauncher(page);
  await button(page, 'Open from Flexo').click();
  const picker = page.getByRole('dialog', { name: 'Open from Flexo' });
  await picker
    .getByRole('combobox', { name: 'Project', exact: true })
    .selectOption(project);
  await picker
    .getByRole('combobox', { name: 'Branch', exact: true })
    .selectOption(branch);
  await button(page, 'Open local copy').click();
  const plot = page.getByRole('group', { name: 'part def Plot', exact: true });
  await expect(plot).toContainText('width : DataValue = 11');
  await button(page, 'Show source and model').click();
  const source = page.getByRole('textbox', {
    name: 'SysML source',
    exact: true,
  });
  return { posts, state, source, plot };
}
test('version history stages only the selected inverse and requires a separate save', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  const { posts, source, plot } = await connect(page);
  const review = await open(page);
  await expect(review.getByRole('region', { name: 'Before' })).toContainText(
    'part apple',
  );
  await expect(review.getByRole('region', { name: 'After' })).toContainText(
    'part maple',
  );
  await expect(
    review
      .getByRole('region', { name: 'Before' })
      .getByText('apple', { exact: true }),
  ).toBeVisible();
  await expect(
    review
      .getByRole('region', { name: 'After' })
      .getByText('maple', { exact: true }),
  ).toBeVisible();
  await expect(
    review.getByText('Download a full .sysml copy', { exact: true }),
  ).toHaveCount(0);
  const earlier = review.getByRole('button', { name: /Plot.width/ });
  await earlier.press('Enter');
  await expect(review.getByRole('region', { name: 'Before' })).toContainText(
    'width = 8',
  );
  await expect(review.getByRole('region', { name: 'After' })).toContainText(
    'width = 11',
  );
  await expect(
    review
      .getByRole('region', { name: 'Before' })
      .getByText('8', { exact: true }),
  ).toBeVisible();
  await expect(
    review
      .getByRole('region', { name: 'After' })
      .getByText('11', { exact: true }),
  ).toBeVisible();
  await button(page, 'Show full source').click();
  await expect(review.getByRole('region', { name: 'After' })).toContainText(
    'part apple',
  );
  await page.keyboard.press('Escape');
  await expect(button(page, 'Version history')).toBeFocused();
  await expect(source).toHaveSource(text);
  await open(page);
  await earlier.click();
  await button(page, 'Prepare reversal').click();
  await expect(review).not.toBeVisible();
  await expect(source).toHaveSource(revert);
  await expect(plot).toContainText('DataValue = 11');
  const copy = (await downloadProject(page)).bundle;
  expect(copy.documents[0]!.text).toBe(text);
  expect(copy.drafts[0]!.text).toBe(revert);
  await button(page, 'Apply source').click();
  await expect(plot).toContainText('width : DataValue = 8');
  await expect(
    page.getByRole('group', {
      name: 'part maple : Orchard::Tree',
      exact: true,
    }),
  ).toBeVisible();
  expect(posts).toEqual([]);
  await button(page, 'Save to Flexo').click();
  await expect(
    page.getByRole('dialog', { name: 'Save to Flexo' }),
  ).toContainText(head);
  expect(posts).toEqual([
    {
      path: '/flexo-api/review',
      body: { project, branch, commit: head, text: revert },
    },
  ]);
  await button(page, 'Confirm value change').click();
  await expect(page.getByRole('banner')).toContainText(saved.slice(0, 8));
  expect(posts).toHaveLength(2);
  expect(posts[1]).toEqual({ path: '/flexo-api/commit', body: { ticket } });
  expect(consoleErrors).toEqual([]);
});
test('version history preserves drafts and unsaved applied changes while browsing', async ({
  page,
}) => {
  const { posts, source, plot } = await connect(page);
  const changed = text.replace('width = 11', 'width = 7');
  await fillSource(source, changed);
  const review = await open(page);
  await expect(review.getByRole('region', { name: 'Before' })).toContainText(
    'part apple',
  );
  await expect(button(page, 'Prepare reversal')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(source).toHaveSource(changed);
  await button(page, 'Apply source').click();
  await expect(plot).toContainText('DataValue = 7');
  await open(page);
  await expect(button(page, 'Prepare reversal')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(source).toHaveSource(changed);
  expect(posts).toEqual([]);
});

test('version history rejects a misleading reverse edit and a branch change during inspection', async ({
  page,
}) => {
  const { posts, state, source } = await connect(page);
  state.history.changes[1]!.revertText = start;
  const review = await open(page);
  await expect(review.getByRole('alert')).toBeVisible();
  await expect(review).not.toContainText('part apple');
  await expect(button(page, 'Prepare reversal')).toHaveCount(0);
  await page.keyboard.press('Escape');
  state.history = structuredClone(history);
  await open(page);
  await expect(button(page, 'Prepare reversal')).toBeEnabled();
  state.head = saved;
  await button(page, 'Prepare reversal').click();
  await expect(review.getByRole('alert')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(source).toHaveSource(text);
  expect(posts).toEqual([]);
});

test('history follows verified pages and never offers to undo a superseded value', async ({
  page,
}) => {
  const { state, posts, source } = await connect(page);
  const c1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const c2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const c3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const prior = (commit: string, parent: string, from: number) => ({
    ...item,
    commit,
    parent,
    before: start.replace('width = 8', 'width = ' + from),
    after: start.replace('width = 8', 'width = ' + (from + 1)),
    oldType: String(from),
    newType: String(from + 1),
    revertText: null,
  });
  state.history.more = true;
  state.history.changes.push(prior(seed, c1, 7), prior(c1, c2, 6));
  state.older = { ...history, changes: [prior(c2, c3, 5)] };
  const review = await open(page);
  await expect(button(page, 'Newer changes')).toBeDisabled();
  await button(page, 'Older changes').click();
  await expect(review).toContainText('Reached import');
  await expect(review.getByRole('region', { name: 'Before' })).toContainText(
    'width = 5',
  );
  await expect(review.getByRole('region', { name: 'After' })).toContainText(
    'width = 6',
  );
  await expect(button(page, 'Prepare reversal')).toBeDisabled();
  await expect(button(page, 'Older changes')).toBeDisabled();
  await button(page, 'Newer changes').click();
  await expect(button(page, 'Prepare reversal')).toBeEnabled();
  // Break continuity while leaving the source text and head intact.
  state.older.changes[0]!.commit = saved;
  await button(page, 'Older changes').click();
  await expect(review.getByRole('alert')).toBeVisible();
  await expect(button(page, 'Prepare reversal')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(source).toHaveSource(text);
  expect(posts).toEqual([]);
});

test('pending verification after comparison blocks the reversal even at the same model head', async ({
  page,
}) => {
  const { posts, source } = await connect(page);
  const review = await open(page);
  await expect(button(page, 'Prepare reversal')).toBeEnabled();
  await page.route(
    '**/history',
    (route) =>
      route.fulfill({ status: 409, json: { error: 'Checkpoint changed.' } }),
    { times: 1 },
  );
  await button(page, 'Prepare reversal').click();
  await expect(review.getByRole('alert')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(source).toHaveSource(text);
  expect(posts).toEqual([]);
});

test('closing history while checking a reversal cancels the draft', async ({
  page,
}) => {
  const { source, posts } = await connect(page);
  const review = await open(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    '**/snapshot',
    async (route) => {
      await gate;
      await route.fallback();
    },
    { times: 1 },
  );
  const started = page.waitForRequest('**/snapshot');
  await button(page, 'Prepare reversal').click();
  await started;
  await expect(review).toContainText('Checking the current branch');
  await page.keyboard.press('Escape');
  await expect(button(page, 'Version history')).toBeFocused();
  release();
  await open(page);
  await expect(button(page, 'Prepare reversal')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(source).toHaveSource(text);
  expect(posts).toEqual([]);
});

test('history diagrams evaluate both revisions and focus the changed declaration without editing', async ({
  page,
}) => {
  const results = await observeExplorations(page);
  const { posts, source, plot } = await connect(page);
  const unchanged = (await downloadProject(page)).bundle;
  const review = await open(page);
  const before = review.getByRole('figure', { name: 'Before diagram' });
  const after = review.getByRole('figure', { name: 'After diagram' });
  const compare = button(page, 'Compare diagrams');
  await compare.press('Enter');
  await expect(
    before.getByRole('group', { name: 'part apple : Orchard::Tree' }),
  ).toBeVisible();
  await expect(
    after.getByRole('group', { name: 'part maple : Orchard::Tree' }),
  ).toBeVisible();
  await review.getByRole('button', { name: /Plot.width/ }).click();
  await expect(before).toHaveCount(0);
  await compare.click();
  for (const [panel, value] of [
    [before, 8],
    [after, 11],
  ] as const) {
    await expect(
      panel.getByRole('group', { name: 'attribute width', exact: true }),
    ).toContainText('DataValue = ' + value);
    await expect(panel.getByLabel('Current zoom')).toHaveText('100%');
  }
  const evaluations = results.filter(
    (item) =>
      item.request.scope.kind === 'element' &&
      item.request.scope.subject === 'Orchard::Plot',
  );
  expect(evaluations).toHaveLength(4);
  expect(
    evaluations.map((item) =>
      item.correspondence.some(
        (entry) => entry.subject.qualifiedName === 'Orchard::Plot::apple',
      ),
    ),
  ).toEqual([true, false, true, true]);
  await page.keyboard.press('Escape');
  await expect(button(page, 'Version history')).toBeFocused();
  await expect(source).toHaveSource(text);
  await expect(plot).toContainText('width : DataValue = 11');
  expect((await downloadProject(page)).bundle).toEqual(unchanged);
  expect(posts).toEqual([]);
});

test('failed or cancelled history previews retain the verified source and local draft', async ({
  page,
}) => {
  const { posts, source } = await connect(page);
  const draft = text.replace('width = 11', 'width = 7');
  await fillSource(source, draft);
  const review = await open(page);
  await page.route('**/semantic.worker-*.js', (route) => route.abort(), {
    times: 1,
  });
  await button(page, 'Compare diagrams').click();
  await expect(review.getByRole('alert')).toContainText(
    'Could not evaluate both diagrams',
  );
  await expect(review.getByRole('figure')).toHaveCount(0);
  await expect(review.getByRole('region', { name: 'Before' })).toContainText(
    'part apple',
  );
  await expect(button(page, 'Prepare reversal')).toBeDisabled();
  await button(page, 'Hide diagrams').click();
  await button(page, 'Compare diagrams').click();
  await expect(review).toContainText('Evaluating both model versions');
  await page.keyboard.press('Escape');
  await expect(source).toHaveSource(draft);
  expect(posts).toEqual([]);
});

test('the applied reversal can be undone, redone, and reopened without a server', async ({
  page,
}) => {
  const { posts, plot } = await connect(page);
  const review = await open(page);
  await review.getByRole('button', { name: /Plot.width/ }).click();
  await button(page, 'Prepare reversal').click();
  await button(page, 'Apply source').click();
  await expect(plot).toContainText('DataValue = 8');
  await button(page, 'Undo source').click();
  await expect(plot).toContainText('DataValue = 11');
  await button(page, 'Redo source').click();
  await expect(plot).toContainText('DataValue = 8');
  const { bundle, buffer } = await downloadProject(page);
  expect(bundle.documents[0]!.text).toBe(revert);
  expect(bundle.drafts).toEqual(bundle.documents);
  await page.unroute('**/app');
  await page.reload();
  await waitForLauncher(page);
  const choice = page.waitForEvent('filechooser');
  await button(page, 'Open files or project').click();
  await (
    await choice
  ).setFiles({
    name: 'orchard.sysml-project.json',
    mimeType: 'application/json',
    buffer,
  });
  await expect(plot).toContainText('DataValue = 8');
  await expect(
    page.getByRole('group', {
      name: 'part maple : Orchard::Tree',
      exact: true,
    }),
  ).toBeVisible();
  await expect(button(page, 'Version history')).toHaveCount(0);
  expect((await downloadProject(page)).bundle).toEqual(bundle);
  expect(posts).toEqual([]);
});

test('An edit made before the first review can be transferred using verified current history', async ({
  page,
}) => {
  const { posts, source, plot, state } = await connect(page);
  const local = text.replace('width = 11', 'width = 12');
  const remote = text.replace('maple', 'plum');
  const both = remote.replace('width = 11', 'width = 12');
  const writePaths: string[] = [];
  state.history = {
    ...history,
    commit: saved,
    text: remote,
    changes: [
      {
        ...history.changes[0]!,
        commit: saved,
        parent: head,
        before: text,
        after: remote,
        oldName: 'maple',
        newName: 'plum',
        revertText: text,
      },
    ],
  };
  let stale = false;
  await page.route('**/flexo-api/**', async (route) => {
    const req = route.request();
    if (req.method() === 'POST') {
      writePaths.push(new URL(req.url()).pathname);
      return route.fulfill({ status: 412, json: { error: 'Branch changed.' } });
    }
    if (req.url().endsWith('/snapshot'))
      return route.fulfill({
        json: {
          project,
          branch,
          commit: stale ? seed : saved,
          text: remote,
          count: 18,
          pages: 1,
          canRename: true,
          canAppend: true,
          canRetype: true,
          canExtend: true,
          canResolve: true,
          canHistory: true,
        },
      });
    return route.fallback();
  });
  await fillSource(source, local);
  await button(page, 'Apply source').click();
  await expect(plot).toContainText('DataValue = 12');
  await button(page, 'Save to Flexo').click();
  await button(page, 'Compare with Flexo').click();
  await expect(button(page, 'Check transfer')).toBeVisible({ timeout: 5000 });
  await button(page, 'Check transfer').click();
  await expect(button(page, 'Keep my change')).toBeVisible();
  stale = true;
  await button(page, 'Keep my change').click();
  await expect(page.getByText(/Could not confirm the new base/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(source).toHaveSource(local);
  stale = false;
  await button(page, 'Resolve conflict').click();
  await button(page, 'Compare with Flexo').click();
  await button(page, 'Check transfer').click();
  await button(page, 'Keep my change').click();
  await expect(source).toHaveSource(both);
  await expect(button(page, 'Apply source')).toBeEnabled();
  await expect(button(page, 'Save to Flexo')).toBeVisible();
  expect(writePaths).toEqual(['/flexo-api/review']);
  expect(posts).toEqual([]);
});

test('An unreviewed edit follows five verified changes across pages and stays a local draft', async ({
  page,
}) => {
  const { posts, source, plot, state } = await connect(page);
  const local = text.replace('width = 11', 'width = 12');
  const names = ['maple', 'pine', 'oak', 'fir', 'ash', 'plum'];
  const commits = [
    head,
    ...['a', 'b', 'c', 'd'].map(
      (c) => c.repeat(8) + '-1111-4111-8111-111111111111',
    ),
    saved,
  ];
  const changes = names
    .slice(1)
    .map((newName, i) => ({
      ...history.changes[0]!,
      commit: commits[i + 1]!,
      parent: commits[i]!,
      before: text.replace('maple', names[i]!),
      after: text.replace('maple', newName),
      oldName: names[i]!,
      newName,
      revertText: null,
    }))
    .reverse();
  const remote = changes[0]!.after;
  state.head = saved;
  state.history = {
    ...history,
    commit: saved,
    text: remote,
    more: true,
    changes: changes.slice(0, 4),
  };
  state.older = { ...state.history, more: false, changes: changes.slice(4) };
  const requests: string[] = [];
  await page.route('**/flexo-api/**', async (route) => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    requests.push(new URL(req.url()).pathname);
    return route.fulfill({ status: 412, json: { error: 'Branch changed.' } });
  });
  await fillSource(source, local);
  await button(page, 'Apply source').click();
  await expect(plot).toContainText('DataValue = 12');
  await button(page, 'Save to Flexo').click();
  await button(page, 'Compare with Flexo').click();
  await button(page, 'Check transfer').click();
  await expect(page.getByText(/Checked 5 commits/)).toBeVisible({
    timeout: 5000,
  });
  await button(page, 'Keep my change').click();
  await expect(source).toHaveSource(remote.replace('width = 11', 'width = 12'));
  await expect(button(page, 'Apply source')).toBeEnabled();
  expect(requests).toEqual(['/flexo-api/review']);
  expect(posts).toEqual([]);
});

test('full source files recover a historical addition without replacing a draft or uploading', async ({
  page,
}) => {
  const { state, source, posts } = await connect(page, true);
  const parent = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const before = start.replace('        attribute width = 8;\n', '');
  state.history.changes.push({
    ...item,
    kind: 'attribute',
    commit: seed,
    parent,
    before,
    after: start,
    oldName: null,
    oldType: null,
    newType: '8',
    revertText: null,
  });
  const draft = text.replace('width = 11', 'width = 7');
  await fillSource(source, draft);
  const review = await open(page);
  await review.getByRole('button', { name: /Added Plot.width/ }).click();
  await expect(button(page, 'Prepare reversal')).toBeDisabled();
  await review
    .getByText('Download a full .sysml copy', { exact: true })
    .press('Enter');
  await expect(review).toContainText('a new alias');
  const copies = [];
  for (const [side, commit, expected] of [
    ['before', parent, before],
    ['after', seed, start],
  ] as const) {
    const pending = page.waitForEvent('download');
    await button(page, 'Download ' + side + ' .sysml').click();
    const file = await pending;
    expect(file.suggestedFilename()).toBe(
      'model-' + side + '-' + commit.slice(0, 8) + '.sysml',
    );
    const bytes = await buffer(await file.createReadStream());
    expect(bytes).toEqual(Buffer.from(expected));
    copies.push({
      name: file.suggestedFilename(),
      mimeType: 'text/plain',
      buffer: bytes,
    });
  }
  await review.getByRole('button', { name: /Plot.apple/ }).click();
  await expect(
    review.getByText('a new alias', { exact: false }),
  ).not.toBeVisible();
  await page.keyboard.press('Escape');
  await expect(source).toHaveSource(draft);
  await expect(page.getByRole('banner')).toContainText(head.slice(0, 8));
  expect(posts).toEqual([]);
  await button(page, 'Projects').click();
  await button(page, 'Import to Flexo').click();
  const importer = page.getByRole('dialog', { name: 'Import to Flexo' });
  for (const file of copies) {
    await importer
      .getByLabel('SysML file', { exact: true })
      .setInputFiles(file);
    await expect(
      importer.getByRole('region', { name: 'Import preview' }),
    ).toContainText(file.buffer.toString());
  }
  const alias = importer.getByLabel('Project alias', { exact: true });
  await expect(alias).toHaveValue('');
  await expect(button(page, 'Check with Flexo')).toBeDisabled();
  await alias.fill('orchard-copy');
  await expect(button(page, 'Check with Flexo')).toBeEnabled();
  await button(page, 'Cancel').click();
  await button(page, 'Resume project').click();
  await expect(source).toHaveSource(draft);
  expect(posts).toEqual([]);
});

function updates(count = 2) {
  const values = [11, 12, 13, 14, 15, 16];
  const ids = [
    head,
    saved,
    ticket,
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  ];
  const sourceAt = (index: number) =>
    text.replace('width = 11', 'width = ' + values[index]);
  const changes = values
    .slice(1, count + 1)
    .map((value, index) => ({
      ...item,
      commit: ids[index + 1]!,
      parent: ids[index]!,
      before: sourceAt(index),
      after: sourceAt(index + 1),
      oldType: String(values[index]),
      newType: String(value),
      revertText: null,
    }))
    .reverse();
  return {
    ...history,
    commit: ids[count]!,
    text: sourceAt(count),
    more: count > 4,
    changes: changes.slice(0, 4),
  };
}

test('Check for updates shows intervening commits and leaves a downloaded local draft intact', async ({
  page,
}) => {
  const { posts, state, source, plot } = await connect(page);
  const banner = page.getByRole('banner');
  await expect(banner).toContainText('not downloaded');
  await expect(banner).not.toContainText('modified');
  const draft = text.replace('width = 11', 'width = 19');
  await fillSource(source, draft);
  await expect(banner).toContainText('local draft');
  const exported = (await downloadProject(page)).bundle;
  await expect(banner).toContainText('local draft');
  const review = await open(page);
  await expect(button(page, 'Prepare reversal')).toBeDisabled();
  state.history = updates();
  state.head = state.history.commit;
  await button(page, 'Check for updates').click();
  await expect(review).toContainText('2 newer changes');
  await expect(review).toContainText(state.head.slice(0, 8));
  await expect(button(page, 'Prepare reversal')).toHaveCount(0);
  await expect(review.getByRole('region', { name: 'After' })).toContainText(
    'width = 13',
  );
  await review.getByRole('button', { name: /Plot.width · 11 → 12/ }).click();
  await expect(review.getByRole('region', { name: 'Before' })).toContainText(
    'width = 11',
  );
  await button(page, 'Compare diagrams').click();
  await expect(
    review
      .getByRole('figure', { name: 'After diagram' })
      .getByRole('group', { name: 'attribute width', exact: true }),
  ).toContainText('DataValue = 12');
  await page.keyboard.press('Escape');
  await expect(source).toHaveSource(draft);
  await expect(plot).toContainText('DataValue = 11');
  expect((await downloadProject(page)).bundle).toEqual(exported);
  await button(page, 'Apply source').click();
  await expect(banner).toContainText('source changed');
  expect(posts).toEqual([]);
});

test('Check for updates follows a continuous second page only as far as the open base', async ({
  page,
}) => {
  const { posts, state, source } = await connect(page);
  state.history = updates(5);
  state.head = state.history.commit;
  state.older = { ...state.history, more: false, changes: updates(1).changes };
  const review = await open(page);
  await expect(review.getByRole('alert')).toBeVisible();
  await button(page, 'Check for updates').click();
  await expect(review).toContainText('5 newer changes');
  await expect(review.getByRole('region', { name: 'After' })).toContainText(
    'width = 16',
  );
  await button(page, 'Older changes').click();
  await expect(review.getByRole('region', { name: 'After' })).toContainText(
    'width = 12',
  );
  await expect(button(page, 'Older changes')).toBeDisabled();
  await button(page, 'Newer changes').click();
  await expect(review.getByRole('region', { name: 'Before' })).toContainText(
    'width = 15',
  );
  state.older.changes[0]!.parent = first;
  await button(page, 'Check for updates').click();
  await expect(review.getByRole('alert')).toBeVisible();
  await expect(review).not.toContainText('width = 16');
  await expect(button(page, 'Prepare reversal')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(source).toHaveSource(text);
  expect(posts).toEqual([]);
});

test('Check for updates requires exact base source even with the right commit', async ({
  page,
}) => {
  const { state, posts, source } = await connect(page);
  const review = await open(page);
  await expect(button(page, 'Prepare reversal')).toBeEnabled();
  await button(page, 'Check for updates').click();
  await expect(review).toContainText('No newer changes');
  await expect(button(page, 'Prepare reversal')).toBeEnabled();
  state.history = updates(1);
  state.history.changes[0]!.before = text.replace('width = 11', 'width = 9');
  state.history.changes[0]!.oldType = '9';
  state.head = state.history.commit;
  await button(page, 'Check for updates').click();
  await expect(review.getByRole('alert')).toBeVisible();
  await expect(review).not.toContainText('width = 9');
  await expect(button(page, 'Prepare reversal')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(source).toHaveSource(text);
  expect(posts).toEqual([]);
});

test('Check for updates distinguishes a later restoration from an untouched branch', async ({
  page,
}) => {
  const { state, posts, source } = await connect(page);
  const review = await open(page);
  await expect(button(page, 'Prepare reversal')).toBeEnabled();
  const next = updates();
  next.changes[0]!.after = text;
  next.changes[0]!.newType = '11';
  next.text = text;
  state.history = next;
  state.head = next.commit;
  await button(page, 'Check for updates').click();
  await expect(review).toContainText('2 newer changes');
  await expect(review.getByRole('region', { name: 'Before' })).toContainText(
    'width = 12',
  );
  await expect(review.getByRole('region', { name: 'After' })).toContainText(
    'width = 11',
  );
  await expect(button(page, 'Prepare reversal')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(source).toHaveSource(text);
  expect(posts).toEqual([]);
});
