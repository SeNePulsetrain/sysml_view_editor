import { buffer } from 'node:stream/consumers';
import type { Locator, Page, Route } from '@playwright/test';
import {
  test,
  expect,
  waitForLauncher,
  fillSource,
  downloadProject,
} from './support';

const project = '11111111-1111-4111-8111-111111111111';
const branch = '22222222-2222-4222-8222-222222222222';
const commit = '33333333-3333-4333-8333-333333333333';
const ticket = '44444444-4444-4444-8444-444444444444';
const alias = 'garden-lab';
const text =
  'package Garden {\n    part def Plot {\n        part oak : Garden::Tree;\n    }\n    part def Tree;\n}\n';
const raw =
  'package Garden {\r\n  part def Plot {\r\n    part oak : Garden::Tree;\r\n  }\r\n  part def Tree;\r\n}\r\n';
const review = { ticket, alias, text, count: 12 };
const receipt = { alias, project, branch, commit };
const check = { path: '/flexo-api/import/review', body: { alias, text } };
const confirm = { path: '/flexo-api/import/confirm', body: { ticket } };
const projects = '/flexo-api/projects';
const branches = `${projects}/${project}/branches`;
const snapshot = `${branches}/${branch}/snapshot`;
const otherBranch = '66666666-6666-4666-8666-666666666666';
const otherSnapshot = `${branches}/${otherBranch}/snapshot`;
const savedBranch = {
  project,
  branch,
  commit,
  text,
  count: 12,
  pages: 1,
  canRename: true,
  canAppend: true,
  canRetype: true,
};
const previewCalls = [
  { path: projects },
  { path: branches },
  { path: snapshot },
];

function button(scope: Page | Locator, name: string) {
  return scope.getByRole('button', { name, exact: true });
}

function importDialog(page: Page) {
  return page.getByRole('dialog', { name: 'Import to Flexo', exact: true });
}

type Reply = (route: Route) => Promise<void>;
// Mock only the optional same-origin gateway. The browser validates the actual
// selected file and the editor opens the imported text through its own engines.
async function launch(
  page: Page,
  options: {
    flags?: string[];
    review?: Reply;
    confirm?: Reply;
    otherSnapshot?: Reply;
    canExtend?: false;
    library?: Reply;
  } = {},
) {
  const calls: { path: string; body?: unknown }[] = [];
  const flags = options.flags ?? ['flexo-gateway', 'flexo-import'];
  if (flags.length)
    await page.route('**/app', async (route) => {
      const response = await route.fetch();
      const meta = flags
        .map((name) => `<meta name="${name}" content="enabled">`)
        .join('');
      const body = (await response.text()).replace('<head>', '<head>' + meta);
      await route.fulfill({ response, body });
    });
  await page.route('**/flexo-api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    expect(url.origin).toBe(new URL(page.url()).origin);
    expect(url.search).toBe('');
    expect(request.headers()['x-flexo-client']).toBe('editor');
    expect(request.headers().authorization).toBeUndefined();
    const path = url.pathname;
    if (request.method() === 'POST') {
      expect(request.headers()['content-type']).toContain('application/json');
      calls.push({ path, body: request.postDataJSON() });
      if (path === check.path)
        return options.review
          ? options.review(route)
          : route.fulfill({ json: review });
      expect(path).toBe(confirm.path);
      return options.confirm
        ? options.confirm(route)
        : route.fulfill({ json: receipt });
    }
    expect(request.method()).toBe('GET');
    calls.push({ path });
    if (path === projects)
      return options.library
        ? options.library(route)
        : route.fulfill({ json: [{ id: project, name: alias }] });
    if (path === branches) {
      const items = [{ id: branch, name: 'main' }];
      if (options.otherSnapshot) items.push({ id: otherBranch, name: 'other' });
      return route.fulfill({ json: items });
    }
    if (path === otherSnapshot && options.otherSnapshot)
      return options.otherSnapshot(route);
    expect(path).toBe(snapshot);
    return route.fulfill({
      json: {
        ...savedBranch,
        canExtend: options.canExtend === false ? undefined : true,
      },
    });
  });
  await page.goto('/app');
  await waitForLauncher(page);
  expect(calls).toEqual([]);
  return calls;
}

async function previewBranch(page: Page, trigger: Page | Locator = page) {
  await button(trigger, 'Open from Flexo').click();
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
  await expect(picker).toContainText(commit);
  return picker;
}

async function chooseFile(
  dialog: Locator,
  content = raw,
  name = 'local-only.sysml',
) {
  await dialog.getByLabel('SysML file', { exact: true }).setInputFiles({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.from(content),
  });
}

for (const partial of [false, true]) {
  test(
    'Flexo warns about hidden projects with ' +
      (partial ? 'a usable sibling' : 'an empty library'),
    async ({ page }) => {
      const calls = await launch(page, {
        library: (route) =>
          route.fulfill({
            headers: { 'X-Flexo-Incomplete': '1' },
            json: partial ? [{ id: project, name: alias }] : [],
          }),
      });
      await button(page, 'Open from Flexo').click();
      const picker = page.getByRole('dialog', {
        name: 'Open from Flexo',
        exact: true,
      });
      const warning = picker.getByRole('alert');
      await expect(warning).toContainText(
        'Do not repeat an interrupted import.',
      );
      if (partial) {
        await picker
          .getByRole('combobox', { name: 'Project', exact: true })
          .selectOption(project);
        await picker
          .getByRole('combobox', { name: 'Branch', exact: true })
          .selectOption(branch);
        await expect(button(picker, 'Download .sysml')).toBeEnabled();
        await expect(warning).toBeVisible();
        expect(calls).toEqual(previewCalls);
      } else {
        await expect(button(picker, 'Open local copy')).toBeDisabled();
        expect(calls).toEqual([{ path: projects }]);
      }
    },
  );
}

async function prepare(page: Page) {
  await button(page, 'Import to Flexo').click();
  const dialog = importDialog(page);
  await chooseFile(dialog);
  await expect(
    dialog.getByRole('region', { name: 'Import preview', exact: true }),
  ).toContainText(text);
  const input = dialog.getByRole('textbox', {
    name: 'Project alias',
    exact: true,
  });
  await expect(input).toHaveValue('');
  await expect(button(dialog, 'Check with Flexo')).toBeDisabled();
  await input.fill(alias);
  await expect(button(dialog, 'Check with Flexo')).toBeEnabled();
  return dialog;
}

function gate() {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { pending, release };
}

test('Flexo import stays hidden without both gateway and import flags', async ({
  page,
}) => {
  for (const flags of [[], ['flexo-gateway'], ['flexo-import']]) {
    const calls = await launch(page, { flags });
    await expect(button(page, 'Import to Flexo')).toHaveCount(0);
    if (flags.includes('flexo-gateway'))
      await expect(button(page, 'Open from Flexo')).toBeEnabled();
    await expect(button(page, 'Open files or project')).toBeEnabled();
    expect(calls).toEqual([]);
    await page.unroute('**/app');
    await page.unroute('**/flexo-api/**');
  }
});

test('Flexo import rejects unsupported files and aliases locally and invalidates a prior preview', async ({
  page,
}) => {
  const calls = await launch(page);
  const dialog = await prepare(page);
  const checkButton = button(dialog, 'Check with Flexo');
  const input = dialog.getByRole('textbox', {
    name: 'Project alias',
    exact: true,
  });
  await input.fill('demo');
  await expect(checkButton).toBeDisabled();
  await input.fill(alias);
  await expect(checkButton).toBeEnabled();
  await chooseFile(dialog, raw, 'plain.txt');
  await expect(dialog.getByRole('alert')).toContainText(
    'Choose one .sysml file.',
  );
  await expect(checkButton).toBeDisabled();
  await chooseFile(dialog, '// only local\n' + raw);
  await expect(dialog.getByRole('alert')).toContainText(
    'Comments are not supported.',
  );
  await chooseFile(
    dialog,
    'package Test {part def Root {\r\n\r\npart item:Missing;}}',
  );
  await expect(dialog.getByRole('alert')).toHaveText(
    'Line 3. The part type is missing. Define it in this package.',
  );
  await expect(
    dialog.getByRole('region', { name: 'Import preview', exact: true }),
  ).toHaveCount(0);
  await expect(checkButton).toBeDisabled();
  await button(dialog, 'Cancel').click();
  await expect(dialog).not.toBeVisible();
  expect(calls).toEqual([]);
});

test('Flexo import sends only the canonical source after review is requested and opens the new project only on request', async ({
  page,
}) => {
  const hold = gate();
  const calls = await launch(page, {
    confirm: async (route) => {
      await hold.pending;
      await route.fulfill({ json: receipt });
    },
  });
  const dialog = await prepare(page);
  expect(calls).toEqual([]);
  await button(dialog, 'Check with Flexo').click();
  const create = button(dialog, 'Confirm import');
  await expect(create).toBeEnabled();
  expect(calls).toEqual([check]);
  try {
    await create.click();
    await expect.poll(() => calls).toEqual([check, confirm]);
    await expect(create).toBeDisabled();
    await expect(button(dialog, 'Cancel')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
  } finally {
    hold.release();
  }
  await expect(dialog.getByRole('status')).toContainText(
    'Created garden-lab in Flexo.',
  );
  expect(calls).toEqual([check, confirm]);
  const picker = await previewBranch(page, dialog);
  await button(picker, 'Open local copy').click();
  const diagram = page.getByRole('region', { name: 'Diagram', exact: true });
  for (const name of [
    'part oak : Garden::Tree',
    'composition oak: Plot to oak',
    'typing : oak to Tree',
  ])
    await expect(
      diagram.getByRole('group', { name, exact: true }),
    ).toBeVisible();
  const { bundle } = await downloadProject(page);
  expect(bundle.documents).toEqual([{ name: 'generated.sysml', text }]);
  expect(bundle.drafts).toEqual(bundle.documents);
  expect(calls).toEqual([check, confirm, ...previewCalls]);
});
for (const refusal of [
  {
    why: 'engine refusal',
    status: 422,
    json: { error: 'Remote diagnostic' },
    message: 'The Flexo engine could not verify this model.',
  },
  {
    why: 'wrong alias',
    status: 200,
    json: { ...review, alias: 'another-lab' },
  },
  {
    why: 'wrong source',
    status: 200,
    json: { ...review, text: text.replace('oak', 'elm') },
  },
  { why: 'wrong element count', status: 200, json: { ...review, count: 13 } },
]) {
  test(`Flexo import refuses confirmation after a review with ${refusal.why}`, async ({
    page,
  }) => {
    const calls = await launch(page, {
      review: (route) =>
        route.fulfill({ status: refusal.status, json: refusal.json }),
    });
    const dialog = await prepare(page);
    await button(dialog, 'Check with Flexo').click();
    await expect(dialog.getByRole('alert')).toContainText(
      refusal.message ?? 'The Flexo review does not match this preview.',
    );
    await expect(button(dialog, 'Confirm import')).toHaveCount(0);
    await button(dialog, 'Cancel').click();
    expect(calls).toEqual([check]);
  });
}

test('Flexo import discards a late review after cancellation', async ({
  page,
}) => {
  const hold = gate();
  const finished = gate();
  const calls = await launch(page, {
    review: async (route) => {
      await hold.pending;
      try {
        await route.fulfill({ json: review });
      } finally {
        finished.release();
      }
    },
  });
  const dialog = await prepare(page);
  try {
    await button(dialog, 'Check with Flexo').click();
    await expect.poll(() => calls).toEqual([check]);
    await button(dialog, 'Cancel').click();
    await expect(dialog).not.toBeVisible();
    await expect(button(page, 'Import to Flexo')).toBeFocused();
    await button(page, 'Import to Flexo').click();
    await expect(dialog).toBeVisible();
  } finally {
    hold.release();
  }
  await finished.pending;
  await expect(
    dialog.getByRole('textbox', { name: 'Project alias', exact: true }),
  ).toHaveValue('');
  await expect(dialog.getByLabel('SysML file', { exact: true })).toHaveValue(
    '',
  );
  await expect(button(dialog, 'Check with Flexo')).toBeDisabled();
  await expect(button(dialog, 'Confirm import')).toHaveCount(0);
  expect(calls).toEqual([check]);
});

test('Flexo import discards the previous ticket after an alias edit and refuses an expired replacement', async ({
  page,
}) => {
  const changed = 'another-lab';
  const nextTicket = '55555555-5555-4555-8555-555555555555';
  const calls = await launch(page, {
    review: (route) =>
      route.fulfill({
        json:
          route.request().postDataJSON().alias === alias
            ? review
            : { ...review, alias: changed, ticket: nextTicket },
      }),
    confirm: (route) =>
      route.fulfill({ status: 409, json: { error: 'Expired' } }),
  });
  const dialog = await prepare(page);
  await button(dialog, 'Check with Flexo').click();
  const create = button(dialog, 'Confirm import');
  await expect(create).toBeEnabled();
  await dialog
    .getByRole('textbox', { name: 'Project alias', exact: true })
    .fill(changed);
  await expect(create).toHaveCount(0);
  expect(calls).toEqual([check]);
  await button(dialog, 'Check with Flexo').click();
  await create.click();
  await expect(dialog.getByRole('alert')).toContainText(
    'The import ticket has expired or the alias is no longer available.',
  );
  await expect(create).toHaveCount(0);
  expect(calls).toEqual([
    check,
    { path: check.path, body: { alias: changed, text } },
    { path: confirm.path, body: { ticket: nextTicket } },
  ]);
});

for (const outcome of ['lost connection', 'mismatched receipt']) {
  test(`Flexo import reports an unknown outcome without retry after a ${outcome}`, async ({
    page,
  }) => {
    const calls = await launch(page, {
      confirm: (route) =>
        outcome === 'lost connection'
          ? route.abort('connectionreset')
          : route.fulfill({ json: { ...receipt, alias: 'another-lab' } }),
    });
    const dialog = await prepare(page);
    await button(dialog, 'Check with Flexo').click();
    await button(dialog, 'Confirm import').click();
    await expect(dialog.getByRole('alert')).toContainText(
      'The import outcome is unknown.',
    );
    await expect(button(dialog, 'Open from Flexo')).toBeEnabled();
    await expect(button(dialog, 'Confirm import')).toHaveCount(0);
    await button(dialog, 'Done').click();
    await waitForLauncher(page);
    expect(calls).toEqual([check, confirm]);
  });
}

async function localDraft(page: Page) {
  await button(page, 'New project').click();
  await page
    .getByRole('textbox', { name: 'Project name', exact: true })
    .fill('Bench');
  await button(page, 'Create project').click();
  const source = page.getByRole('textbox', {
    name: 'SysML source',
    exact: true,
  });
  await expect(source).toHaveSource('package Bench {\n\n}\n');
  const before = (await downloadProject(page)).bundle;
  const draft = before.documents[0]!.text + '// local draft\npart';
  await fillSource(source, draft);
  await expect(page.getByRole('banner')).toContainText('modified');
  await button(page, 'Projects').click();
  await waitForLauncher(page);
  return async () => {
    await button(page, 'Resume project').click();
    await expect(source).toHaveSource(draft);
    expect((await downloadProject(page)).bundle).toEqual({
      ...before,
      drafts: [{ name: 'model.sysml', text: draft }],
    });
  };
}

test('Flexo import leaves an existing local project and unapplied draft intact after creation', async ({
  page,
}) => {
  const calls = await launch(page);
  const resumeAndCheck = await localDraft(page);
  const dialog = await prepare(page);
  await button(dialog, 'Check with Flexo').click();
  await button(dialog, 'Confirm import').click();
  await expect(dialog.getByRole('status')).toContainText(
    'Created garden-lab in Flexo.',
  );
  await button(dialog, 'Done').click();
  await resumeAndCheck();
  expect(calls).toEqual([check, confirm]);
});

test('Flexo source download uses the selected commit without changing its alias or the local draft', async ({
  page,
}) => {
  const calls = await launch(page);
  const resumeAndCheck = await localDraft(page);
  const picker = await previewBranch(page);
  const pending = page.waitForEvent('download');
  await button(picker, 'Download .sysml').click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe('model-33333333.sysml');
  const bytes = await buffer(await download.createReadStream());
  expect(bytes).toEqual(Buffer.from(text, 'utf8'));
  await expect(picker).toContainText(commit);
  const selected = picker.getByRole('combobox', {
    name: 'Project',
    exact: true,
  });
  await expect(selected).toHaveValue(project);
  await expect(
    selected.getByRole('option', { name: alias, selected: true, exact: true }),
  ).toHaveCount(1);
  await expect(
    picker.getByRole('combobox', { name: 'Branch', exact: true }),
  ).toHaveValue(branch);
  expect(calls).toEqual(previewCalls);
  await button(picker, 'Cancel').click();

  await button(page, 'Import to Flexo').click();
  const dialog = importDialog(page);
  await dialog.getByLabel('SysML file', { exact: true }).setInputFiles({
    name: download.suggestedFilename(),
    mimeType: 'text/plain',
    buffer: bytes,
  });
  await expect(
    dialog.getByRole('region', { name: 'Import preview', exact: true }),
  ).toContainText(text);
  await expect(
    dialog.getByRole('textbox', { name: 'Project alias', exact: true }),
  ).toHaveValue('');
  await expect(button(dialog, 'Check with Flexo')).toBeDisabled();
  await button(dialog, 'Cancel').click();
  await resumeAndCheck();
  expect(calls).toEqual(previewCalls);
});

test('Flexo source download disappears while switching branches and stays hidden for a mismatched snapshot', async ({
  page,
}) => {
  const hold = gate();
  const calls = await launch(page, {
    otherSnapshot: async (route) => {
      await hold.pending;
      await route.fulfill({ json: { ...savedBranch, canExtend: true } });
    },
  });
  const picker = await previewBranch(page);
  const action = button(picker, 'Download .sysml');
  await expect(action).toBeEnabled();
  try {
    await picker
      .getByRole('combobox', { name: 'Branch', exact: true })
      .selectOption(otherBranch);
    await expect
      .poll(() => calls)
      .toEqual([...previewCalls, { path: otherSnapshot }]);
    await expect(action).toHaveCount(0);
    await expect(picker).not.toContainText(commit);
  } finally {
    hold.release();
  }
  await expect(picker.getByRole('alert')).toHaveText(
    'Flexo returned incomplete or mismatched data.',
  );
  await expect(action).toHaveCount(0);
  await expect(button(picker, 'Open local copy')).toBeDisabled();
  expect(calls).toEqual([...previewCalls, { path: otherSnapshot }]);
});

for (const missing of ['import flag', 'extension capability']) {
  test(`Flexo source download is unavailable without the ${missing}`, async ({
    page,
  }) => {
    const calls = await launch(
      page,
      missing === 'import flag'
        ? { flags: ['flexo-gateway'] }
        : { canExtend: false },
    );
    const picker = await previewBranch(page);
    await expect(button(picker, 'Open local copy')).toBeEnabled();
    await expect(button(picker, 'Download .sysml')).toHaveCount(0);
    expect(calls).toEqual(previewCalls);
  });
}
async function updatedBranch(page: Page, fail = false) {
  const calls = await launch(page);
  const previous = [
    {
      commit: '77777777-7777-4777-8777-777777777777',
      text: text.replace('oak', 'elm'),
    },
    {
      commit: '88888888-8888-4888-8888-888888888888',
      text: text.replace('oak', 'ash'),
    },
  ];
  const writes: unknown[] = [];
  let accepted = false;
  await page.route('**' + snapshot, (route) =>
    route.fulfill({
      json: accepted
        ? { ...savedBranch, canExtend: true, canResolve: true }
        : {
            project,
            branch,
            commit,
            text,
            count: 12,
            pages: 1,
            update: { previous, ticket },
          },
    }),
  );
  await page.route('**/flexo-api/transfer/accept', (route) => {
    expect(route.request().method()).toBe('POST');
    writes.push(route.request().postDataJSON());
    if (fail)
      return route.fulfill({ status: 409, json: { error: 'private text' } });
    accepted = true;
    return route.fulfill({ json: { project, branch, ticket, commit } });
  });
  const picker = await previewBranch(page);
  const update = button(picker, 'Update local checkpoint');
  await expect(update).toBeVisible();
  await expect(picker).toContainText('2 new commits');
  await expect(button(picker, 'Download .sysml')).toHaveCount(0);
  expect(writes).toEqual([]);
  return { picker, update, calls, writes };
}

test('Flexo checkpoint review previews the source and needs explicit local approval before editing', async ({
  page,
}) => {
  const { picker, update, calls, writes } = await updatedBranch(page);
  await picker.getByText('Review source versions', { exact: true }).click();
  await expect(
    picker.getByRole('region', { name: 'Source versions' }),
  ).toContainText('part elm');
  await expect(
    picker.getByRole('region', { name: 'Source versions' }),
  ).toContainText('part ash');
  await expect(
    picker.getByRole('region', { name: 'Source versions' }),
  ).toContainText('part oak');
  await update.click();
  await expect(update).toHaveCount(0);
  await expect(picker).toContainText('Edit drawing');
  await button(picker, 'Open local copy').click();
  await expect(button(page, 'Save to Flexo')).toBeEnabled();
  await button(page, 'Show source and model').click();
  await expect(
    page.getByRole('textbox', { name: 'SysML source', exact: true }),
  ).toHaveSource(text);
  expect(writes).toEqual([{ project, branch, ticket }]);
  expect(calls).toEqual(previewCalls.slice(0, 2));
});
test('Flexo checkpoint review can be dismissed without changing the saved version', async ({
  page,
}) => {
  const { picker, writes } = await updatedBranch(page);
  await page.keyboard.press('Escape');
  await expect(picker).not.toBeVisible();
  expect(writes).toEqual([]);
  await expect(button(page, 'Open from Flexo')).toBeFocused();
});
test('Flexo checkpoint review fails closed on a stale update and does not retry', async ({
  page,
}) => {
  const { picker, update, writes } = await updatedBranch(page, true);
  await update.click();
  await expect(picker.getByRole('alert')).toContainText('Could not confirm');
  await expect(picker).not.toContainText('private text');
  await expect(button(picker, 'Open local copy')).toBeDisabled();
  await expect(update).toHaveCount(0);
  await button(picker, 'Retry').click();
  await expect(update).toBeVisible();
  expect(writes).toEqual([{ project, branch, ticket }]);
});

test('Flexo checkpoint review permits a local copy with no server save controls', async ({
  page,
}) => {
  const { picker, writes } = await updatedBranch(page);
  await button(picker, 'Open local copy').click();
  await button(page, 'Show source and model').click();
  await expect(
    page.getByRole('textbox', { name: 'SysML source', exact: true }),
  ).toHaveSource(text);
  await expect(button(page, 'Save to Flexo')).toHaveCount(0);
  await expect(button(page, 'Edit drawing')).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('Flexo checkpoint review holds the selection while updating and rejects a different head', async ({
  page,
}) => {
  const { picker, update } = await updatedBranch(page);
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let writes = 0;
  await page.route('**/flexo-api/transfer/accept', async (route) => {
    writes++;
    await wait;
    await route.fulfill({ json: { project, branch, commit, ticket } });
  });
  await page.route('**' + snapshot, (route) =>
    route.fulfill({
      json: {
        ...savedBranch,
        canExtend: true,
        canResolve: true,
        commit: otherBranch,
      },
    }),
  );
  try {
    await update.click();
    await expect.poll(() => writes).toBe(1);
    await expect(
      picker.getByRole('combobox', { name: 'Branch', exact: true }),
    ).toBeDisabled();
    await expect(button(picker, 'Open local copy')).toBeDisabled();
    await expect(button(picker, 'Cancel')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(picker).toBeVisible();
  } finally {
    release();
  }
  await expect(picker.getByRole('alert')).toContainText('Could not confirm');
  await expect(button(picker, 'Open local copy')).toBeDisabled();
  expect(writes).toBe(1);
});
