import type { Page, Route } from '@playwright/test';
import {
  test,
  expect,
  waitForLauncher,
  downloadProject,
  fillSource,
} from './support';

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

type Updates = {
  dark?: boolean;
  history?: (route: Route) => Promise<void>;
  proposals?: (route: Route) => Promise<void>;
  review: (route: Route) => Promise<void>;
  cancel?: (route: Route) => Promise<void>;
  confirm?: (route: Route) => Promise<void>;
  status?: (route: Route) => Promise<void>;
};

// Simulate only gateway responses. Opening and downloading use the real editor.
async function open(
  page: Page,
  respond: (route: Route) => Promise<void>,
  extra: 'direct' | 'indirect' | undefined = undefined,
  updates?: Updates,
) {
  const paths: string[] = [];
  const posts: { path: string; body: unknown }[] = [];
  await page.route('**/app', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: (await response.text()).replace(
        '<head>',
        '<head><meta name="flexo-gateway" content="enabled">' +
          (updates?.history
            ? '<meta name="flexo-team" content="enabled">'
            : ''),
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
    expect(request.headers()['x-flexo-client']).toBe('editor');
    const path = new URL(request.url()).pathname;
    if (updates && request.method() === 'POST') {
      expect(request.headers()['content-type']).toContain('application/json');
      expect(request.headers().authorization).toBeUndefined();
      posts.push({ path, body: request.postDataJSON() });
      if (path === reviewPath) return updates.review(route);
      if (path === cancelPath)
        return updates.cancel
          ? updates.cancel(route)
          : route.fulfill({ json: { cancelled: true } });
      if (path === statusPath) {
        expect(updates.status).toBeDefined();
        return updates.status!(route);
      }
      expect(path).toBe(confirmPath);
      expect(updates.confirm).toBeDefined();
      return updates.confirm!(route);
    }
    expect(request.method()).toBe('GET');
    if (path === proposalsPath && updates?.proposals)
      return updates.proposals(route);
    if (path === '/flexo-api/library/audit' && updates?.history)
      return updates.history(route);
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
          ...(updates ? { canRepin: true } : {}),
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
  if (updates?.dark) {
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Appearance' })
      .getByLabel('Theme', { exact: true })
      .selectOption('dark');
    await page.getByRole('button', { name: 'Done', exact: true }).click();
  }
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
  return { picker, input, opener, branchField, paths, posts };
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
const reviewPath = '/flexo-api/library/review';
const confirmPath = '/flexo-api/library/confirm';
const statusPath = '/flexo-api/library/status';
const cancelPath = '/flexo-api/library/cancel';
const change = {
  project,
  branch,
  base: commit,
  library: library.project,
  from: library.commit,
  to: candidate,
};
const ticket = id(40);
const receipt = { ...change, usage: id(41), commit: id(42) };
const reviewCall = { path: reviewPath, body: change };
const confirmCall = { path: confirmPath, body: { ...change, ticket } };
const statusCall = { path: statusPath, body: confirmCall.body };
const cancelCall = { path: cancelPath, body: { ...change, ticket } };
function cleanReport() {
  const report = comparison();
  report.candidate = {
    ...report.current,
    revisions: report.candidate.revisions,
  };
  return report;
}
const approved = { ticket, usage: receipt.usage, report: cleanReport() };
const approve = (route: Route) => route.fulfill({ json: approved });

async function simulate(page: Page, updates?: Updates, report = cleanReport()) {
  const controls = await open(
    page,
    (route) => route.fulfill({ json: report }),
    undefined,
    updates,
  );
  const { input, picker } = controls;
  await input.fill(candidate);
  await input.press('Enter');
  await expect(
    picker.getByRole('region', { name: 'Library comparison' }),
  ).toBeVisible();
  const button = (name: string) =>
    picker.getByRole('button', { name, exact: true });
  return {
    ...controls,
    button,
    review: button('Review library update'),
    confirm: button('Confirm library update'),
  };
}

for (const width of [1440, 390]) {
  test(
    'review and explicitly confirm one library update at ' + width + 'px',
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const { picker, review, confirm, posts, button } = await simulate(page, {
        dark: width === 390,
        review: approve,
        confirm: (route) => route.fulfill({ json: receipt }),
      });
      await expect(confirm).toHaveCount(0);
      expect(posts).toEqual([]);
      await review.click();
      await expect(confirm).toBeEnabled();
      await expect(picker).toContainText('creates a commit');
      await expect(
        picker.getByRole('region', { name: 'Library impact' }),
      ).toHaveCount(0);
      await expect(picker).toContainText(candidate);
      await expect(picker).toContainText(library.commit);
      expect(posts).toEqual([reviewCall]);
      expect(
        await picker.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      ).toBe(true);
      await expect(confirm).toBeInViewport({ ratio: 1 });
      await testInfo.attach('Library confirmation', {
        body: await page.screenshot({
          path: testInfo.outputPath('library-review.png'),
        }),
        contentType: 'image/png',
      });
      await confirm.click();
      await expect(button('Reload branch')).toBeVisible();
      await expect(picker).toContainText(receipt.commit);
      await expect(
        picker.getByRole('region', { name: 'Library comparison' }),
      ).toHaveCount(0);
      await expect(button('Open local copy')).toBeDisabled();
      expect(posts).toEqual([reviewCall, confirmCall]);
      await button('Reload branch').click();
      await expect(button('Open local copy')).toBeEnabled();
      await expect(confirm).toHaveCount(0);
      expect(posts).toEqual([reviewCall, confirmCall]);
    },
  );
}

test('library updates are hidden without a capability even with two clean analyses', async ({
  page,
}) => {
  const { review, confirm, button } = await simulate(page);
  await expect(button('Load proposals')).toHaveCount(0);
  await expect(review).toHaveCount(0);
  await expect(confirm).toHaveCount(0);
});

for (const failing of ['current', 'candidate'] as const) {
  test(
    'library updates require clean ' + failing + ' analysis',
    async ({ page }) => {
      const report = cleanReport();
      report[failing] = {
        ...report[failing],
        clean: false,
        warnings: 1,
        diagnostics: 1,
      };
      const { review, posts } = await simulate(
        page,
        { review: approve },
        report,
      );
      await expect(review).toHaveCount(0);
      expect(posts).toEqual([]);
    },
  );
}

test('discard library tickets on cancellation, edits or branch changes', async ({
  page,
}) => {
  const { review, confirm, button, input, branchField, posts } = await simulate(
    page,
    { review: approve },
  );
  await review.click();
  await expect(confirm).toBeVisible();
  await button('Cancel review').click();
  await expect(input).toBeFocused();
  await expect(confirm).toHaveCount(0);
  await expect(review).toHaveCount(0);
  await input.press('Enter');
  await review.click();
  await expect(confirm).toBeVisible();
  await input.fill(id(22));
  await expect(confirm).toHaveCount(0);
  await input.fill(candidate);
  await input.press('Enter');
  await review.click();
  await expect(confirm).toBeVisible();
  await branchField.selectOption(id(4));
  await expect(confirm).toHaveCount(0);
  expect(posts).toEqual([reviewCall, cancelCall, reviewCall, reviewCall]);
});

test('reject a verified but different report even if both analyses stay clean', async ({
  page,
}) => {
  const report = cleanReport();
  report.preview.files = [];
  const { picker, review, confirm, posts, button } = await simulate(page, {
    review: (route) => route.fulfill({ json: { ...approved, report } }),
  });
  await review.click();
  await expect(picker.getByRole('alert')).toContainText('Could not verify');
  await expect(confirm).toHaveCount(0);
  await expect(button('Open local copy')).toBeDisabled();
  expect(posts).toEqual([reviewCall]);
});

for (const failure of [
  { status: 409, text: 'out of date' },
  { status: 422, text: 'rejected' },
  { status: 502, text: 'unknown' },
  { status: 200, text: 'unknown' },
  { status: 0, text: 'unknown' },
]) {
  test(
    'require a fresh snapshot after library confirmation outcome ' +
      failure.status,
    async ({ page }) => {
      const { review, confirm, picker, posts, button } = await simulate(page, {
        review: approve,
        status: (route) =>
          route.fulfill({ status: 409, json: { error: 'raw private error' } }),
        confirm: (route) =>
          failure.status
            ? route.fulfill({
                status: failure.status,
                json:
                  failure.status === 200
                    ? { ...receipt, usage: id(45) }
                    : { error: 'raw private error' },
              })
            : route.abort('connectionreset'),
      });
      await review.click();
      await confirm.click();
      await expect(picker.getByRole('alert')).toContainText(failure.text);
      if (failure.text === 'unknown')
        await expect(picker.getByRole('alert')).toContainText(
          'Do not retry. Check the Flexo branch history and reload the branch.',
        );
      await expect(picker).not.toContainText('raw private error');
      await expect(confirm).toHaveCount(0);
      await expect(button('Open local copy')).toBeDisabled();
      await expect(button('Reload branch')).toBeEnabled();
      expect(posts).toEqual(
        failure.status === 0
          ? [reviewCall, confirmCall, statusCall]
          : [reviewCall, confirmCall],
      );
    },
  );
}

test('discard late library review when the candidate changes', async ({
  page,
}) => {
  const held: Route[] = [];
  const { input, review, confirm, button, posts } = await simulate(page, {
    review: async (route) => {
      held.push(route);
    },
  });
  await review.click();
  await expect(button('Cancel review')).toBeVisible();
  await expect.poll(() => held.length).toBe(1);
  await input.fill(id(60));
  await held[0]!.fulfill({ json: approved });
  await expect(confirm).toHaveCount(0);
  await expect(review).toHaveCount(0);
  await expect(input).toHaveValue(id(60));
  expect(posts).toEqual([reviewCall]);
});

test('expire a library review after five minutes without submitting it', async ({
  page,
}) => {
  await page.clock.install();
  const { review, confirm, button, posts } = await simulate(page, {
    review: approve,
  });
  await review.click();
  await expect(confirm).toBeEnabled();
  await page.clock.fastForward(300_001);
  await expect(button('Reload branch')).toBeVisible();
  await expect(confirm).toHaveCount(0);
  expect(posts).toEqual([reviewCall]);
});

test('keep the branch and dialog stable while a confirmed library update is in flight', async ({
  page,
}) => {
  const held: Route[] = [];
  const { picker, review, confirm, button, input, branchField, posts } =
    await simulate(page, {
      review: approve,
      confirm: async (route) => {
        held.push(route);
      },
    });
  await review.click();
  await confirm.click();
  await expect.poll(() => held.length).toBe(1);
  try {
    await expect(input).toBeDisabled();
    await expect(branchField).toBeDisabled();
    await expect(confirm).toBeDisabled();
    await expect(button('Cancel review')).toBeDisabled();
    await expect(button('Open local copy')).toBeDisabled();
    await expect(button('Cancel')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(picker).toBeVisible();
  } finally {
    await held[0]!.fulfill({ json: receipt });
  }
  await expect(button('Reload branch')).toBeFocused();
  expect(posts).toEqual([reviewCall, confirmCall]);
});

test('a library commit keeps the open project and its draft on the original pin', async ({
  page,
}) => {
  const { picker, opener, input, posts } = await open(
    page,
    (route) => route.fulfill({ json: cleanReport() }),
    undefined,
    { review: approve, confirm: (route) => route.fulfill({ json: receipt }) },
  );
  const action = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await action('Open local copy').click();
  const editor = page.getByRole('textbox', {
    name: 'SysML source',
    exact: true,
  });
  await expect(editor).toHaveSource(source);
  const original = (await downloadProject(page)).bundle;
  const draft = source + '\n// retained local draft';
  await fillSource(editor, draft);
  await expect(page.getByRole('banner')).toContainText('modified');
  await action('Projects').click();
  await waitForLauncher(page);
  await opener.click();
  await picker.getByLabel('Project', { exact: true }).selectOption(project);
  await picker.getByLabel('Branch', { exact: true }).selectOption(branch);
  await picker.getByText('1 pinned library', { exact: true }).click();
  await input.fill(candidate);
  await input.press('Enter');
  await action('Review library update').click();
  await action('Confirm library update').click();
  await expect(action('Reload branch')).toBeVisible();
  await action('Cancel').click();
  await action('Resume project').click();
  await expect(editor).toHaveSource(draft);
  const saved = (await downloadProject(page)).bundle;
  expect(saved).toEqual({
    ...original,
    drafts: original.drafts.map((file) =>
      file.name === 'generated.sysml' ? { ...file, text: draft } : file,
    ),
  });
  expect(posts).toEqual([reviewCall, confirmCall]);
});

test('keep a clean simulation read-only when another library pin would also change', async ({
  page,
}) => {
  const report = comparison(true);
  report.candidate = {
    ...report.current,
    revisions: report.candidate.revisions.map((pin) =>
      pin.project === other.project ? { ...pin, commit: id(76) } : pin,
    ),
  };
  // The indirect commit can change even when its generated text is identical.
  const { picker, input, posts } = await open(
    page,
    (route) => route.fulfill({ json: report }),
    'indirect',
    { review: approve },
  );
  await input.fill(candidate);
  await input.press('Enter');
  await expect(picker).toContainText(
    'This candidate also changes other library pins.',
  );
  await expect(
    picker.getByRole('button', { name: 'Review library update' }),
  ).toHaveCount(0);
  expect(posts).toEqual([]);
});

test('cancel a pending review locally without posting a ticket', async ({
  page,
}) => {
  const held: Route[] = [];
  const { review, confirm, button, input, posts } = await simulate(page, {
    review: async (route) => {
      held.push(route);
    },
  });
  await review.click();
  await expect.poll(() => held.length).toBe(1);
  await button('Cancel review').click();
  await held[0]!.fulfill({ json: approved });
  await expect(input).toBeFocused();
  await expect(confirm).toHaveCount(0);
  expect(posts).toEqual([reviewCall]);
});
for (const status of [409, 200, 0]) {
  test(
    'drop the local review immediately when a cancellation cannot be verified ' +
      status,
    async ({ page }) => {
      const held: Route[] = [];
      const { review, confirm, button, picker, posts } = await simulate(page, {
        review: approve,
        cancel: async (route) => {
          held.push(route);
        },
      });
      await review.click();
      await expect(confirm).toBeVisible();
      await button('Cancel review').click();
      await expect.poll(() => held.length).toBe(1);
      try {
        await expect(confirm).toHaveCount(0);
        await expect(button('Cancel review')).toHaveCount(0);
        await expect(button('Compare commits')).toBeDisabled();
        await expect(picker).toContainText('Cancelling review');
      } finally {
        if (status)
          await held[0]!.fulfill({ status, json: { cancelled: false } });
        else await held[0]!.abort('connectionreset');
      }
      await expect(picker.getByRole('alert')).toContainText(
        'Review closed locally.',
      );
      await expect(button('Reload branch')).toBeFocused();
      await expect(button('Open local copy')).toBeDisabled();
      expect(posts).toEqual([reviewCall, cancelCall]);
    },
  );
}

const proposalsPath = '/flexo-api/library/proposals';
const suggestion = {
  id: id(70),
  library: library.project,
  from: library.commit,
  to: candidate,
};
const viewImpact = {
  current: { views: 3, unavailable: 0 },
  candidate: { views: 5, unavailable: 0 },
  added: 2,
  removed: 0,
  changed: 1,
  lost: 0,
  recovered: 0,
  unchanged: 2,
  unverified: 0,
};
const secondSuggestion = {
  impact: viewImpact,
  id: id(71),
  library: other.project,
  from: other.commit,
  to: id(72),
};
const proposed = { project, branch, base: commit, proposals: [suggestion] };

async function suggestions(
  page: Page,
  respond: (route: Route) => Promise<void>,
  extra?: 'direct' | 'indirect',
  dark = false,
) {
  const calls: string[] = [];
  const controls = await open(
    page,
    (route) => route.fulfill({ json: cleanReport() }),
    extra,
    {
      review: approve,
      dark,
      proposals: async (route) => {
        const request = route.request();
        expect(request.headers().authorization).toBeUndefined();
        expect(request.postData()).toBeNull();
        calls.push(new URL(request.url()).search);
        await respond(route);
      },
    },
  );
  const button = (name: string) =>
    controls.picker.getByRole('button', { name, exact: true });
  return {
    ...controls,
    calls,
    load: button('Load proposals'),
    useProposal: button('Use proposal'),
  };
}

for (const width of [1440, 390]) {
  test(
    'use a proposal to fill the selected direct pin without network writes at ' +
      width +
      'px',
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const { picker, input, load, useProposal, calls, paths, posts } =
        await suggestions(
          page,
          (route) =>
            route.fulfill({
              json: { ...proposed, proposals: [suggestion, secondSuggestion] },
            }),
          'direct',
          width === 390,
        );
      const choose = picker.getByRole('combobox', {
        name: 'Direct library project',
      });
      const proposals = picker.getByRole('combobox', {
        name: 'Proposal',
        exact: true,
      });
      await expect(load).toBeEnabled();
      await expect(useProposal).toHaveCount(0);
      expect(calls).toEqual([]);
      await load.press('Enter');
      await proposals.selectOption(secondSuggestion.id);
      await expect(picker).toContainText(secondSuggestion.id);
      await expect(picker).toContainText(secondSuggestion.to);
      await expect(picker).toContainText(
        '3 current · 1 changed · 2 added · 5 total',
      );
      await expect(choose).toHaveValue(library.project);
      await expect(input).toHaveValue('');
      await useProposal.focus();
      await expect(useProposal).toBeInViewport({ ratio: 1 });
      expect(
        await picker.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      ).toBe(true);
      await testInfo.attach('Library proposals', {
        body: await page.screenshot({
          path: testInfo.outputPath('library-proposals.png'),
        }),
        contentType: 'image/png',
      });
      await useProposal.press('Enter');
      await expect(choose).toHaveValue(other.project);
      await expect(input).toHaveValue(secondSuggestion.to);
      await expect(input).toBeFocused();
      await expect(
        picker.getByRole('region', { name: 'Library comparison' }),
      ).toHaveCount(0);
      await choose.selectOption(library.project);
      await expect(input).toHaveValue('');
      expect(calls).toEqual(['']);
      expect(paths).toEqual([]);
      expect(posts).toEqual([]);
    },
  );
}

test('using a proposal clears a previous ticket for the same commit without posting', async ({
  page,
}) => {
  const { picker, input, load, useProposal, paths, posts, calls } =
    await suggestions(page, (route) => route.fulfill({ json: proposed }));
  const confirm = picker.getByRole('button', {
    name: 'Confirm library update',
  });
  const review = picker.getByRole('button', { name: 'Review library update' });
  await load.click();
  await useProposal.click();
  await expect(input).toHaveValue(candidate);
  expect(paths).toEqual([]);
  expect(posts).toEqual([]);
  await input.press('Enter');
  await review.click();
  await expect(confirm).toBeVisible();
  await load.click();
  await useProposal.click();
  await expect(confirm).toHaveCount(0);
  await expect(review).toHaveCount(0);
  await expect(input).toHaveValue(candidate);
  await expect(input).toBeFocused();
  expect(calls).toEqual(['', '']);
  expect(paths).toEqual([usage]);
  expect(posts).toEqual([reviewCall]);
});

test('reject the full proposal list for malformed, indirect, or unsafe suggestions without replacing manual input', async ({
  page,
}) => {
  const invalid = [
    { ...proposed, project: id(93) },
    { ...proposed, branch: id(94) },
    { ...proposed, extra: 'private' },
    { ...proposed, proposals: [suggestion, secondSuggestion] },
    {
      ...proposed,
      proposals: Array.from({ length: 17 }, (_, index) => ({
        ...suggestion,
        id: id(101 + index),
        to: id(134 + index),
      })),
    },
    ...[
      { from: id(93) },
      { to: library.commit },
      { to: candidate.toUpperCase() },
      { id: suggestion.id, to: id(80) },
      { note: 'private' },
      { impact: { ...viewImpact, removed: 1 } },
      { impact: null },
    ].map((change) => ({
      ...proposed,
      proposals: [
        suggestion,
        { ...suggestion, id: id(81), to: id(82), ...change },
      ],
    })),
  ];
  const replies: unknown[] = [
    proposed,
    ...invalid,
    { ...proposed, proposals: [] },
  ];
  const { picker, input, load, useProposal, calls, paths, posts } =
    await suggestions(
      page,
      (route) => route.fulfill({ json: replies.shift() }),
      'indirect',
    );
  await input.fill(id(79));
  await load.click();
  await expect(useProposal).toBeVisible();
  for (let index = 0; index < invalid.length; index++) {
    await load.click();
    await expect.poll(() => calls.length).toBe(index + 2);
    await expect(picker.getByRole('alert')).toContainText(
      'Could not verify the proposals',
    );
    await expect(useProposal).toHaveCount(0);
    await expect(picker).not.toContainText('private');
  }
  await load.click();
  await expect(picker).toContainText('No proposals for this branch.');
  await expect(useProposal).toHaveCount(0);
  await expect(input).toHaveValue(id(79));
  expect(paths).toEqual([]);
  expect(posts).toEqual([]);
});

test('stale proposal base invalidates the branch without writing', async ({
  page,
}) => {
  const { picker, load, useProposal, paths, posts } = await suggestions(
    page,
    (route) => route.fulfill({ json: { ...proposed, base: id(90) } }),
  );
  await load.click();
  await expect(
    picker.getByRole('button', { name: 'Reload branch' }),
  ).toBeFocused();
  await expect(useProposal).toHaveCount(0);
  await expect(
    picker.getByRole('button', { name: 'Open local copy' }),
  ).toBeDisabled();
  expect(paths).toEqual([]);
  expect(posts).toEqual([]);
});

test('discard late proposals after a branch change', async ({ page }) => {
  const held: Route[] = [];
  const { picker, branchField, load, useProposal, paths, posts } =
    await suggestions(page, async (route) => {
      held.push(route);
    });
  await load.click();
  await expect.poll(() => held.length).toBe(1);
  await expect(load).toBeDisabled();
  await branchField.selectOption(id(4));
  await held[0]!.fulfill({ json: proposed });
  await expect(picker.getByText('1 element', { exact: true })).toBeVisible();
  await expect(useProposal).toHaveCount(0);
  await expect(load).toHaveCount(0);
  expect(paths).toEqual([]);
  expect(posts).toEqual([]);
});

for (const outcome of ['verified', 'mismatched', 'unavailable'] as const) {
  test(
    'check once after a lost confirmation without repeating the commit · ' +
      outcome,
    async ({ page }) => {
      const held: Route[] = [];
      const { picker, review, confirm, button, posts, branchField } =
        await simulate(page, {
          review: approve,
          confirm: (route) => route.abort('connectionreset'),
          status: async (route) => {
            held.push(route);
          },
        });
      await review.click();
      await confirm.click();
      await expect.poll(() => held.length).toBe(1);
      try {
        expect(posts).toEqual([reviewCall, confirmCall, statusCall]);
        await expect(confirm).toBeDisabled();
        await expect(button('Cancel review')).toBeDisabled();
        await expect(branchField).toBeDisabled();
        await page.keyboard.press('Escape');
        await expect(picker).toBeVisible();
      } finally {
        const probe = held[0]!;
        if (outcome === 'unavailable') await probe.abort('connectionreset');
        else
          await probe.fulfill({
            json:
              outcome === 'verified' ? receipt : { ...receipt, usage: id(79) },
          });
      }
      await expect(button('Reload branch')).toBeFocused();
      await expect(confirm).toHaveCount(0);
      await expect(button('Open local copy')).toBeDisabled();
      if (outcome === 'verified') {
        await expect(picker).toContainText(receipt.commit);
        await expect(picker.getByRole('alert')).toHaveCount(0);
      } else {
        await expect(picker.getByRole('alert')).toContainText(
          'outcome is unknown. Do not retry.',
        );
        await expect(picker).not.toContainText(receipt.commit);
      }
      expect(posts).toEqual([reviewCall, confirmCall, statusCall]);
    },
  );
}

const libraryDetails = {
  summary: viewImpact,
  types: [
    { name: 'Shapes::Triangle', status: 'added' },
    { name: 'Shapes::Mark', status: 'changed' },
    { name: 'Shapes::Point', status: 'removed' },
  ],
  usages: [{ name: 'Drawing::Canvas::spot', status: 'affected' }],
  views: [
    { view: 'Drawing::Plan', status: 'unchanged' },
    { view: 'Drawing::Overview', status: 'changed' },
    { view: 'Drawing::Profile', status: 'added' },
    { view: 'Drawing::Section', status: 'added' },
    { view: 'Drawing::Side', status: 'unchanged' },
  ],
};

for (const width of [1440, 390]) {
  test(
    'identify part and view impact before confirmation at ' + width + 'px',
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const { picker, review, confirm, posts, input } = await simulate(page, {
        dark: width === 390,
        review: (route) =>
          route.fulfill({ json: { ...approved, details: libraryDetails } }),
      });
      const panel = picker.getByRole('region', { name: 'Library impact' });
      await expect(panel).toHaveCount(0);
      await review.click();
      await expect(confirm).toBeEnabled();
      await expect(panel).toBeVisible();
      const definitions = panel.getByRole('list', { name: 'Part definitions' });
      const usages = panel.getByRole('list', { name: 'Part usages' });
      const views = panel.getByRole('list', { name: 'Views' });
      for (const row of libraryDetails.types) {
        await expect(
          definitions.getByRole('listitem').filter({ hasText: row.name }),
        ).toContainText(row.status);
      }
      await expect(
        usages
          .getByRole('listitem')
          .filter({ hasText: 'Drawing::Canvas::spot' }),
      ).toContainText('affected');
      await expect(views.getByRole('listitem').first()).toContainText(
        'Drawing::Overview',
      );
      for (const row of libraryDetails.views) {
        await expect(
          views.getByRole('listitem').filter({ hasText: row.view }),
        ).toContainText(row.status);
      }
      await expect(panel).toContainText('1 changed · 2 added · 2 unchanged');
      await definitions.focus();
      await page.keyboard.press('Tab');
      await expect(usages).toBeFocused();
      expect(
        await picker.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      ).toBe(true);
      await testInfo.attach('Library impact', {
        body: await page.screenshot({
          path: testInfo.outputPath('library-impact.png'),
        }),
        contentType: 'image/png',
      });
      expect(posts).toEqual([reviewCall]);
      await input.fill(id(93));
      await expect(panel).toHaveCount(0);
      await expect(confirm).toHaveCount(0);
      expect(posts).toEqual([reviewCall]);
    },
  );
}

const noChanges = {
  summary: {
    ...viewImpact,
    current: { views: 0, unavailable: 0 },
    candidate: { views: 0, unavailable: 0 },
    added: 0,
    changed: 0,
    unchanged: 0,
  },
  views: [],
  types: [],
  usages: [],
};
test('distinguish empty impact details from an older review without details', async ({
  page,
}) => {
  const { picker, review, confirm, posts } = await simulate(page, {
    review: (route) =>
      route.fulfill({ json: { ...approved, details: noChanges } }),
  });
  await review.click();
  const panel = picker.getByRole('region', { name: 'Library impact' });
  await expect(panel).toContainText(
    'No changes reported for part definitions.',
  );
  await expect(panel).toContainText('No changes reported for part usages.');
  await expect(panel).toContainText('No views to compare.');
  await expect(confirm).toBeEnabled();
  expect(posts).toEqual([reviewCall]);
});

test('read long names and scroll many affected parts by keyboard at 360px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 720 });
  const name = 'Shapes::' + 'VeryLongPartName'.repeat(60);
  const usages = Array.from({ length: 80 }, (_, i) => ({
    name: 'Drawing::Canvas::spot' + i,
    status: 'affected',
  }));
  const details = {
    ...noChanges,
    types: [{ name, status: 'changed' }],
    usages,
  };
  const { picker, review, confirm, button, posts } = await simulate(page, {
    review: (route) => route.fulfill({ json: { ...approved, details } }),
  });
  await review.click();
  const panel = picker.getByRole('region', { name: 'Library impact' });
  const definitions = panel.getByRole('list', { name: 'Part definitions' });
  await expect(definitions.getByText(name, { exact: true })).toBeVisible();
  expect(
    await definitions.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  expect(
    await picker.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  const list = panel.getByRole('list', { name: 'Part usages' });
  await list.focus();
  await page.keyboard.press('End');
  await expect(
    list.getByText('Drawing::Canvas::spot79', { exact: true }),
  ).toBeInViewport();
  await expect(confirm).toBeEnabled();
  await button('Cancel review').click();
  await expect(panel).toHaveCount(0);
  expect(posts).toEqual([reviewCall, cancelCall]);
});

test('do not offer confirmation when detailed views disagree with the impact summary', async ({
  page,
}) => {
  const details = { ...libraryDetails, views: libraryDetails.views.slice(1) };
  const { picker, review, confirm, button, posts } = await simulate(page, {
    review: (route) => route.fulfill({ json: { ...approved, details } }),
  });
  await review.click();
  await expect(picker.getByRole('alert')).toContainText('Could not verify');
  await expect(confirm).toHaveCount(0);
  await expect(button('Reload branch')).toBeFocused();
  expect(posts).toEqual([reviewCall]);
});

for (const width of [1440, 390]) {
  test(
    'reviewer reads attributed history without submitting a change at ' +
      width +
      'px',
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const event = {
        ...change,
        seq: 2,
        actor: 'bob',
        action: 'saved',
        proposal: id(200),
        related: receipt.commit,
        time: 1700000000000,
      };
      const identity = { author: 'alice', proposal: event.proposal };
      const queries: string[] = [];
      const { picker, button, posts, review, confirm } = await simulate(page, {
        dark: width === 390,
        review: (route) =>
          route.fulfill({
            json: { ...approved, identity, details: libraryDetails },
          }),
        history: (route) => {
          const url = new URL(route.request().url());
          queries.push(url.search);
          const row =
            queries.length === 1
              ? event
              : queries.length === 2
                ? {
                    ...event,
                    seq: 1,
                    actor: 'alice',
                    action: 'proposed',
                    related: null,
                  }
                : { ...event, project: id(788) };
          return route.fulfill({ json: [row] });
        },
      });
      const panel = picker.getByRole('region', {
        name: 'Branch review history',
      });
      expect(queries).toEqual([]);
      await button('Review history').click();
      const latest = panel.getByText(/bob · saved/);
      await latest.focus();
      await page.keyboard.press('Enter');
      await expect(
        panel.getByText(receipt.commit, { exact: true }),
      ).toBeVisible();
      expect(
        await picker.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      ).toBe(true);
      await panel.screenshot({ path: testInfo.outputPath('team-history.png') });
      await button('Earlier events').click();
      await expect(panel.getByText(/alice · proposed/)).toBeVisible();
      await button('Latest events').click();
      await expect(panel.getByRole('alert')).toContainText('Could not verify');
      await expect(panel.getByText(/alice · proposed/)).toHaveCount(0);
      expect(queries).toEqual(['?before=0', '?before=2', '?before=0']);
      expect(posts).toEqual([]);
      await review.click();
      await expect(confirm).toBeEnabled();
      const approval = picker.getByRole('region', { name: 'Library update' });
      await expect(approval.getByText('alice', { exact: true })).toBeVisible();
      await expect(
        approval.getByText(identity.proposal, { exact: true }),
      ).toBeVisible();
      expect(posts).toEqual([reviewCall]);
    },
  );
}
