import type { Page } from '@playwright/test';
import {
  test,
  expect,
  waitForLauncher,
  downloadProject,
  moveNode,
  nodePosition,
  fillSource,
} from './support';
import type { ViewPresentation } from '../../src/lib/workspace/views';

const project = '11111111-1111-4111-8111-111111111111';
const branch = '22222222-2222-4222-8222-222222222222';
const commit = '33333333-3333-4333-8333-333333333333';
const text = `package Orchard {
    part def Plot {
        part apple : Orchard::Tree;
        attribute width = 8;
    }
    part def Tree;
}
`;
const root = '/flexo-api/projects';
const branches = root + '/' + project + '/branches';
const snapshot = branches + '/' + branch + '/snapshot';
const key = { project, branch, commit, owner: 'Plot', kind: 'structure' };
const viewPath =
  branches + '/' + branch + '/views/' + commit + '/Plot/structure';
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true });

async function access(
  page: Page,
  revisions: ViewPresentation[],
  previous?: { after: string; prior: unknown },
) {
  const posts: string[] = [];
  await page.route('**/app', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(
      '<head>',
      '<head><meta name="flexo-gateway" content="enabled"><meta name="flexo-import" content="enabled">',
    );
    await route.fulfill({ response, body });
  });
  await page.route('**/flexo-api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    expect(request.headers()['x-flexo-client']).toBe('editor');
    if (request.method() === 'POST') posts.push(path);
    if (path === root)
      return route.fulfill({ json: [{ id: project, name: 'orchard-demo' }] });
    if (path === branches)
      return route.fulfill({ json: [{ id: branch, name: 'Initial' }] });
    if (path === snapshot)
      return route.fulfill({
        json: {
          project,
          branch,
          commit,
          text: previous?.after ?? text,
          ...(previous ? { canHistory: true } : {}),
          count: 18,
          pages: 1,
          canRename: true,
          canAppend: true,
          canRetype: true,
          canExtend: true,
          canResolve: true,
          canShareViews: true,
        },
      });
    expect(path.startsWith(viewPath)).toBe(true);
    if (previous && path === viewPath + '/prior')
      return route.fulfill({ json: previous.prior });
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      expect(Object.keys(body).sort()).toEqual(['base', 'presentation']);
      if (body.base !== revisions.length)
        return route.fulfill({
          status: 409,
          json: { error: 'Layout changed.' },
        });
      revisions.push(body.presentation);
    }
    const version =
      path === viewPath
        ? revisions.length
        : Number(path.slice(viewPath.length + 1));
    return route.fulfill({
      json: {
        ...key,
        latest: revisions.length,
        version,
        presentation: revisions[version - 1] ?? null,
      },
    });
  });
  await page.goto('/app');
  await waitForLauncher(page);
  await button(page, 'Open from Flexo').click();
  const picker = page.getByRole('dialog', {
    name: 'Open from Flexo',
    exact: true,
  });
  await picker
    .getByRole('combobox', { name: 'Project', exact: true })
    .selectOption(project);
  await picker
    .getByRole('combobox', { name: 'Branch', exact: true })
    .selectOption(branch);
  await expect(picker.getByText('Shared views', { exact: true })).toBeVisible({
    timeout: 5000,
  });
  await picker.getByText('Shared views', { exact: true }).click();
  if (previous) return posts;
  await button(page, 'Open shared view').click();
  await expect(
    page.getByRole('group', { name: 'part def Orchard::Plot', exact: true }),
  ).toBeVisible();
  await expect(button(page, 'Save to Flexo')).toHaveCount(0);
  return posts;
}

test('Flexo shared view keeps a moved layout on reopen and sends no model changes', async ({
  page,
  context,
}) => {
  const versions: ViewPresentation[] = [];
  const posts = await access(page, versions);
  const position = await moveNode(
    page,
    page.getByRole('group', { name: 'part def Orchard::Plot', exact: true }),
  );
  const copy = (await downloadProject(page)).bundle;
  const layout = copy.presentations['SharedViews::structure'];
  expect(layout).toBeDefined();
  await button(page, 'Save layout').click();
  await expect(page.getByRole('dialog', { name: 'Save layout' })).toContainText(
    'Plot',
  );
  await page.keyboard.press('Escape');
  await expect(button(page, 'Save layout')).toBeFocused();
  expect(posts).toEqual([]);
  await button(page, 'Save layout').click();
  await button(page, 'Confirm layout').click();
  await expect(page.getByRole('dialog', { name: 'Save layout' })).toBeHidden();
  expect(versions).toEqual([layout]);
  expect(posts).toEqual([viewPath]);
  const reopened = await context.newPage();
  const reads = await access(reopened, versions);
  const restored = (await downloadProject(reopened)).bundle;
  expect(restored).toEqual(copy);
  expect(restored.documents[0]?.text).toBe(text);
  await expect
    .poll(() =>
      nodePosition(
        reopened.getByRole('group', {
          name: 'part def Orchard::Plot',
          exact: true,
        }),
      ),
    )
    .toEqual(position);
  expect(reads).toEqual([]);
});

test('A stale view keeps its local layout and never retries a competing save', async ({
  page,
}) => {
  const versions: ViewPresentation[] = [];
  const posts = await access(page, versions);
  await moveNode(
    page,
    page.getByRole('group', { name: 'part def Orchard::Plot', exact: true }),
  );
  const copy = (await downloadProject(page)).bundle;
  const mine = copy.presentations['SharedViews::structure']!;
  const theirs = {
    ...mine,
    positions: Object.fromEntries(
      Object.entries(mine.positions).map(([id, p]) => [
        id,
        { ...p, x: p.x + 50 },
      ]),
    ),
  };
  await button(page, 'Save layout').click();
  versions.push(theirs);
  await button(page, 'Confirm layout').click();
  const dialog = page.getByRole('dialog', { name: 'Save layout' });
  await expect(dialog.getByRole('alert')).toContainText('may have changed');
  await expect(button(page, 'Confirm layout')).toBeDisabled();
  await page.keyboard.press('Escape');
  expect((await downloadProject(page)).bundle).toEqual(copy);
  expect(versions).toEqual([theirs]);
  expect(posts).toEqual([viewPath]);
});

test('A view with local source edits cannot publish positions against the saved revision', async ({
  page,
}) => {
  const posts = await access(page, []);
  await button(page, 'Show source and model').click();
  const source = page.getByRole('textbox', {
    name: 'SysML source',
    exact: true,
  });
  await expect(source).toHaveSource(text);
  const draft = text.replace('width = 8', 'width = 12');
  await fillSource(source, draft);
  for (const apply of [false, true]) {
    if (apply) {
      await button(page, 'Apply source').click();
      await expect(
        page.getByRole('group', {
          name: 'part def Orchard::Plot',
          exact: true,
        }),
      ).toContainText('DataValue = 12');
    }
    await button(page, 'Save layout').click();
    await expect(
      page.getByRole('dialog', { name: 'Save layout' }).getByRole('alert'),
    ).toContainText('Only positions');
    await expect(button(page, 'Confirm layout')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(source).toHaveSource(draft);
  }
  expect(posts).toEqual([]);
});

test('The previous layout can seed a later commit only after verified reconciliation and confirmation', async ({
  page,
  context,
}) => {
  const initial = await context.newPage();
  await access(initial, []);
  const plot = (tab: Page) =>
    tab.getByRole('group', { name: 'part def Orchard::Plot', exact: true });
  const position = await moveNode(initial, plot(initial));
  const first = (await downloadProject(initial)).bundle.presentations[
    'SharedViews::structure'
  ]!;
  await initial.close();
  const parent = '44444444-4444-4444-8444-444444444444';
  const after = text.replace('width = 8', 'width = 11');
  const prior = {
    history: {
      project,
      branch,
      commit,
      text: after,
      more: false,
      changes: [
        {
          commit,
          parent,
          before: text,
          after,
          kind: 'value',
          owner: 'Plot',
          oldName: 'width',
          newName: 'width',
          oldType: '8',
          newType: '11',
          element: '55555555-5555-4555-8555-555555555555',
          revertText: text,
        },
      ],
    },
    revision: { ...key, commit, version: 1, latest: 1, presentation: first },
  };
  const versions: ViewPresentation[] = [];
  const posts = await access(page, versions, { after, prior });
  const check = button(page, 'Check earlier model layouts');
  await check.click();
  await expect(
    page.getByText(/Could not verify an earlier layout/),
  ).toBeVisible();
  expect(posts).toEqual([]);
  prior.revision.commit = parent;
  await check.click();
  await button(page, 'Open with retained positions').click();
  await expect(plot(page)).toContainText('DataValue = 11');
  await expect.poll(() => nodePosition(plot(page))).toEqual(position);
  expect(posts).toEqual([]);
  await button(page, 'Save layout').click();
  await button(page, 'Confirm layout').click();
  await expect(page.getByRole('dialog', { name: 'Save layout' })).toBeHidden();
  expect(posts).toEqual([viewPath]);
  expect(versions).toHaveLength(1);
  expect(versions[0]!.sourceHash).not.toEqual(first.sourceHash);
  expect((await downloadProject(page)).bundle.documents[0]?.text).toBe(after);
});
