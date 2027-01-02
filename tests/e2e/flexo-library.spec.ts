import type { Page, Route } from '@playwright/test';
import { test, expect, waitForLauncher, downloadProject } from './support';

const id = (n: number) =>
  'aaaa0000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const project = id(1),
  branch = id(2),
  commit = id(3);
const library = { project: id(10), commit: id(11) };
const candidate = id(12);
const source =
  'package Drawing { private import Shapes::*; part def Canvas { part spot : Mark; } }';
const shapes = 'package Shapes { part def Mark; }';
const projects = '/flexo-api/projects';
const branches = projects + '/' + project + '/branches';
const usage =
  branches +
  '/' +
  branch +
  '/usage/' +
  [commit, library.project, library.commit, candidate].join('/');

const other = { project: id(13), commit: id(14) };
function comparison(extra = false) {
  const others = extra ? [other] : [];
  const base = { project, commit };
  const to = { ...library, commit: candidate };
  const current = {
    revisions: [base, library, ...others],
    documents: 2 + others.length,
    clean: true,
    diagnostics: 0,
    errors: 0,
    warnings: 0,
    references: 0,
  };
  return {
    current,
    candidate: {
      ...current,
      revisions: [base, to, ...others],
      clean: false,
      diagnostics: 1,
      warnings: 1,
      references: 1,
    },
    preview: {
      from: library,
      to,
      root: { kind: 'simulation', base },
      direct: [project],
      indirect: [],
      files: [
        {
          project: library.project,
          added: [],
          removed: [],
          changed: ['generated.sysml'],
        },
      ],
    },
  };
}

// Simulate only gateway responses. Opening and downloading use the real editor.
async function open(
  page: Page,
  respond: (route: Route) => Promise<void>,
  extra: 'direct' | 'indirect' | undefined = undefined,
) {
  const paths: string[] = [];
  await page.route('**/app', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: (await response.text()).replace(
        '<head>',
        '<head><meta name="flexo-gateway" content="enabled">',
      ),
    });
  });
  const pin = {
    ...library,
    documents: [{ name: 'generated.sysml', text: shapes }],
    usages: extra === 'indirect' ? [other] : [],
  };
  const notes = {
    ...other,
    documents: [{ name: 'generated.sysml', text: 'package Notes {}' }],
    usages: [],
  };
  const dependencies = {
    usages: extra === 'direct' ? [library, other] : [library],
    libraries: extra ? [pin, notes] : [pin],
  };
  await page.route('**/flexo-api/**', async (route) => {
    const request = route.request();
    expect(request.method()).toBe('GET');
    expect(request.headers()['x-flexo-client']).toBe('editor');
    const path = new URL(request.url()).pathname;
    if (path === projects)
      return route.fulfill({ json: [{ id: project, name: 'Drawing' }] });
    if (path === branches)
      return route.fulfill({
        json: [
          { id: branch, name: 'main' },
          { id: id(4), name: 'other' },
        ],
      });
    if (path === branches + '/' + branch + '/snapshot')
      return route.fulfill({
        json: {
          project,
          branch,
          commit,
          count: 4,
          pages: 1,
          text: source,
          dependencies,
        },
      });
    if (path === branches + '/' + id(4) + '/snapshot')
      return route.fulfill({
        json: {
          project,
          branch: id(4),
          commit,
          count: 1,
          pages: 1,
          text: 'package Drawing {}',
        },
      });
    expect(path).toBe(usage);
    paths.push(path);
    await respond(route);
  });
  await page.goto('/app');
  await waitForLauncher(page);
  const opener = page.getByRole('button', { name: 'Open from Flexo' });
  await opener.click();
  const picker = page.getByRole('dialog', { name: 'Open from Flexo' });
  await picker.getByLabel('Project', { exact: true }).selectOption(project);
  const branchField = picker.getByLabel('Branch', { exact: true });
  await branchField.selectOption(branch);
  const toggle = picker.getByText(
    extra ? '2 pinned libraries' : '1 pinned library',
    { exact: true },
  );
  await toggle.focus();
  await page.keyboard.press('Enter');
  const input = picker.getByRole('textbox', { name: 'Candidate commit UUID' });
  return { picker, input, opener, branchField, paths };
}

test('simulate a different direct library commit by keyboard and open only the original files', async ({
  page,
}) => {
  const { input, picker, paths } = await open(page, (route) =>
    route.fulfill({ json: comparison() }),
  );
  await page.keyboard.press('Tab');
  await expect(input).toBeFocused();
  for (const bad of ['latest', library.commit.toUpperCase()]) {
    await input.fill(bad);
    await input.press('Enter');
    await expect(input).toBeFocused();
    await expect(picker.getByRole('alert')).toBeVisible();
  }
  expect(paths).toEqual([]);
  await input.fill(candidate.toUpperCase());
  await input.press('Enter');
  const result = picker.getByRole('region', { name: 'Library comparison' });
  await expect(result).toBeVisible();
  await expect(result).toBeFocused();
  await expect(result).toContainText('1 affected project');
  await expect(result).toContainText('1 changed file');
  await expect(result.getByRole('row', { name: 'Warnings 0 1' })).toBeVisible();
  await expect(
    result.getByRole('row', { name: 'Reference issues 0 1' }),
  ).toBeVisible();
  await expect(picker).toContainText(
    'Open local copy always uses the pinned commits.',
  );
  await result.getByText('1 changed file', { exact: true }).click();
  await expect(result).toContainText('generated.sysml');
  await picker.getByRole('button', { name: 'Open local copy' }).click();
  const { bundle } = await downloadProject(page);
  expect(bundle.documents).toEqual([
    { name: 'generated.sysml', text: source },
    {
      name:
        'libraries/' +
        library.project +
        '/' +
        library.commit +
        '/generated.sysml',
      text: shapes,
    },
  ]);
  expect(paths).toEqual([usage]);
});

test('small screens keep direct changes readable and clear stale comparisons on changes or failure', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 720 });
  let calls = 0;
  const { picker, input, opener } = await open(
    page,
    (route) =>
      ++calls === 1
        ? route.fulfill({ json: comparison(true) })
        : route.fulfill({ status: 409, json: { error: 'raw private error' } }),
    'direct',
  );
  const choose = picker.getByRole('combobox', {
    name: 'Direct library project',
  });
  await input.fill(candidate);
  await input.press('Enter');
  const result = picker.getByRole('region', { name: 'Library comparison' });
  await expect(result).toBeVisible();
  expect(
    await picker.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  await choose.selectOption(id(13));
  await expect(result).toHaveCount(0);
  await expect(input).toHaveValue('');
  await choose.selectOption(library.project);
  await input.fill(candidate);
  await input.press('Enter');
  await expect(picker.getByRole('alert')).toContainText('Could not compare');
  await expect(picker).not.toContainText('raw private error');
  await expect(
    picker.getByRole('button', { name: 'Open local copy' }),
  ).toBeEnabled();
  await picker.getByRole('button', { name: 'Cancel' }).click();
  await expect(opener).toBeFocused();
});

test('never target indirect pins or keep pending previews after editing, changing branches or closing', async ({
  page,
}) => {
  const held: Route[] = [];
  const { picker, input, branchField, opener } = await open(
    page,
    async (route) => {
      held.push(route);
    },
    'indirect',
  );
  await expect(
    picker.getByRole('combobox', { name: 'Direct library project' }),
  ).toHaveCount(0);
  await expect(picker.getByText(id(13), { exact: true })).toBeVisible();
  async function start() {
    await input.fill(candidate);
    await input.press('Enter');
    await expect(
      picker.getByRole('button', { name: 'Stop comparison' }),
    ).toBeVisible();
    await expect(
      picker.getByRole('button', { name: 'Open local copy' }),
    ).toBeEnabled();
    await expect(picker.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    await expect.poll(() => held.length).toBe(1);
    return held.shift()!;
  }
  const stopped = await start();
  await picker.getByRole('button', { name: 'Stop comparison' }).click();
  await expect(input).toBeFocused();
  await stopped.fulfill({ json: comparison() });
  const first = await start();
  await input.fill(id(20));
  await first.fulfill({ json: comparison() });
  await expect(
    picker.getByRole('button', { name: 'Compare commits' }),
  ).toBeVisible();
  await expect(
    picker.getByRole('region', { name: 'Library comparison' }),
  ).toHaveCount(0);
  const second = await start();
  await branchField.selectOption(id(4));
  await second.fulfill({ json: comparison() });
  await expect(input).toHaveCount(0);
  await expect(picker.getByText('1 element', { exact: true })).toBeVisible();
  await branchField.selectOption(branch);
  await picker.getByText('2 pinned libraries', { exact: true }).click();
  const third = await start();
  await page.keyboard.press('Escape');
  await third.fulfill({ json: comparison() });
  await expect(opener).toBeFocused();
});
