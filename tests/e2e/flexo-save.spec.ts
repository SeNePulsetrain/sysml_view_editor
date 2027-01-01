import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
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
const firstCommit = '55555555-5555-4555-8555-555555555555';
const secondCommit = '88888888-8888-4888-8888-888888888888';
const thirdCommit = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const confirmations = {
  addition: 'Confirm addition',
  rename: 'Confirm rename',
  retype: 'Confirm type change',
  definition: 'Confirm definition',
  attribute: 'Confirm attribute',
  value: 'Confirm value change',
} as const;
type PartType = 'Dot' | 'Ring' | 'Frame' | 'Tree';
type Review = {
  commit: string;
  element: string;
  oldName: string | null;
  newName: string;
  oldType: PartType | `${number}` | null;
  newType: PartType | `${number}`;
  kind?: keyof typeof confirmations;
  owner?: string;
};
const first: Review = {
  commit,
  element: '44444444-4444-4444-8444-444444444444',
  oldName: 'mark',
  newName: 'pointMarker',
  oldType: 'Dot',
  newType: 'Dot',
};
const second: Review = {
  commit: firstCommit,
  element: '99999999-9999-4999-8999-999999999999',
  oldName: 'label',
  newName: 'spot',
  oldType: 'Dot',
  newType: 'Dot',
};
const addition: Review = {
  commit,
  element: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  oldName: null,
  newName: 'extraDot',
  oldType: null,
  newType: 'Dot',
};
const renameAdded: Review = {
  commit: firstCommit,
  element: addition.element,
  oldName: addition.newName,
  newName: 'anchorPoint',
  oldType: 'Dot',
  newType: 'Dot',
};
const retype: Review = { ...first, newName: 'mark', newType: 'Ring' };
const typeBack: Review = {
  ...retype,
  commit: firstCommit,
  oldType: 'Ring',
  newType: 'Dot',
};
const tickets = [
  '66666666-6666-4666-8666-666666666666',
  '77777777-7777-4777-8777-777777777777',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
];

function reviewPost(base: string, text: string) {
  return {
    path: '/flexo-api/review',
    body: { project, branch, commit: base, text },
  };
}
function commitPost(index: number) {
  return { path: '/flexo-api/commit', body: { ticket: tickets[index] } };
}

function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true });
}

function saveDialog(page: Page) {
  return page.getByRole('dialog', { name: 'Save to Flexo', exact: true });
}

async function expectPart(
  page: Page,
  name: string,
  type = 'Dot',
  owner = 'Canvas',
) {
  const target = type.split('::').at(-1);
  const diagram = page.getByRole('region', { name: 'Diagram', exact: true });
  for (const label of [
    `part ${name} : ${type}`,
    `composition ${name}: ${owner} to ${name}`,
    `typing : ${name} to ${target}`,
  ])
    await expect(
      diagram.getByRole('group', { name: label, exact: true }),
    ).toBeVisible();
}

async function preview(page: Page, expected: Review) {
  const dialog = saveDialog(page);
  await button(page, 'Save to Flexo').click();
  const kind =
    expected.kind ??
    (expected.oldName === null
      ? 'addition'
      : expected.oldType !== expected.newType
        ? 'retype'
        : 'rename');
  const action = confirmations[kind];
  await expect(button(page, action)).toBeEnabled();
  await expect(dialog).toContainText(expected.commit);
  await expect(dialog).toContainText(expected.element);
  const names = new Set([
    expected.owner ?? 'Canvas',
    expected.newName,
    expected.newType,
    expected.oldType,
    expected.oldName,
  ]);
  for (const name of names)
    if (name !== null)
      await expect(dialog.getByText(name, { exact: true })).toBeVisible();
}

async function confirmSave(
  page: Page,
  next: string,
  action: (typeof confirmations)[keyof typeof confirmations] = 'Confirm rename',
) {
  await button(page, action).click();
  await expect(saveDialog(page)).not.toBeVisible();
  await expect(page.getByRole('banner')).toContainText(next.slice(0, 8));
  await expect(button(page, 'Save to Flexo')).toBeEnabled();
}

async function apply(page: Page, text: string, part: string, type = 'Dot') {
  await fillSource(
    page.getByRole('textbox', { name: 'SysML source', exact: true }),
    text,
  );
  await button(page, 'Apply source').click();
  await expectPart(page, part, type);
}

async function rejectLocalChange(page: Page, message: string) {
  await button(page, 'Save to Flexo').click();
  await expect(saveDialog(page).getByRole('alert')).toContainText(message);
  await expect(
    saveDialog(page).getByRole('button', {
      name: /^Confirm (rename|addition|type change)$/,
    }),
  ).toBeDisabled();
  await button(page, 'Cancel').click();
}

async function flexoFixture(fixture?: 'frame' | 'garden') {
  if (fixture === 'garden')
    return {
      text: 'package Garden {\n    part def Plot;\n}\n',
      name: 'Garden example',
      count: 5,
      pages: 1,
    };
  const example = (
    await readFile(
      new URL('../fixtures/flexo-drawing.sysml', import.meta.url),
      'utf8',
    )
  ).replaceAll('\r\n', '\n');
  const framed = fixture === 'frame';
  return {
    text: framed ? addFrame(example) : example,
    name: 'Drawing example',
    count: framed ? 21 : 19,
    pages: 7,
  };
}

// Simulate only the loopback transport. Source changes and the relationships
// in the resulting diagram go through the editor's actual browser engines.
async function openDrawing(
  page: Page,
  options: {
    canAppend?: true;
    canRetype?: true;
    canExtend?: true;
    canResolve?: true;
    fixture?: 'frame' | 'garden';
    reviews?: Review[];
    failure?: 'stale' | 'busy' | 'lost';
  } = {},
) {
  const { text, count, pages, name } = await flexoFixture(options.fixture);
  const firstText = text.replace('part mark :', 'part pointMarker :');
  const secondText = firstText.replace('part label :', 'part spot :');
  const changes = options.reviews ?? [first, second];
  const commits = [firstCommit, secondCommit, thirdCommit];
  let committed = 0;
  const posts: { path: string; body: unknown }[] = [];
  let reviews = 0;
  await page.route('**/app', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(
      '<head>',
      '<head><meta name="flexo-gateway" content="enabled">',
    );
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
    if (request.method() === 'GET') {
      if (path === '/flexo-api/projects')
        return route.fulfill({
          json: [{ id: project, name }],
        });
      if (path === `/flexo-api/projects/${project}/branches`)
        return route.fulfill({ json: [{ id: branch, name: 'main' }] });
      expect(path).toBe(
        `/flexo-api/projects/${project}/branches/${branch}/snapshot`,
      );
      return route.fulfill({
        json: {
          project,
          branch,
          commit,
          text,
          count,
          pages,
          canRename: true,
          canAppend: options.canAppend,
          canRetype: options.canRetype,
          canExtend: options.canExtend,
          canResolve: options.canResolve,
        },
      });
    }
    expect(request.method()).toBe('POST');
    posts.push({ path, body: request.postDataJSON() });
    if (path === '/flexo-api/review') {
      return route.fulfill({
        json: {
          ticket: tickets[reviews++],
          project,
          branch,
          ...changes[options.canResolve ? reviews - 1 : committed],
        },
      });
    }
    expect(path).toBe('/flexo-api/commit');
    if (committed === 1 && options.failure === 'lost')
      return route.abort('connectionreset');
    if (committed === 1 && options.failure === 'busy')
      return route.fulfill({
        status: 409,
        json: { code: 'branch-busy', error: 'Concurrent write' },
      });
    if (committed === 1 && options.failure === 'stale')
      return route.fulfill({ status: 412, json: { error: 'Branch moved' } });
    return route.fulfill({ json: { commit: commits[committed++] } });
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
  await button(page, 'Open local copy').click();
  if (options.fixture === 'garden')
    await expect(definitionNode(page, 'Plot')).toBeVisible();
  else {
    await expectPart(page, 'mark');
    await expectPart(page, 'label');
  }
  await button(page, 'Show source and model').click();
  const source = page.getByRole('textbox', {
    name: 'SysML source',
    exact: true,
  });
  return { source, text, firstText, secondText, posts };
}

test('Flexo requires approval of each rename and advances the baseline to the last saved commit', async ({
  page,
}) => {
  const { source, firstText, secondText, posts } = await openDrawing(page);
  await fillSource(source, firstText);
  await expect(button(page, 'Apply source')).toBeEnabled();
  await rejectLocalChange(page, 'Apply or discard your draft');
  await expect(source).toHaveSource(firstText);
  expect(posts).toEqual([]);

  await button(page, 'Apply source').click();
  await expectPart(page, first.newName);
  const initialCopy = (await downloadProject(page)).bundle;
  expect(initialCopy.documents).toEqual([
    { name: 'generated.sysml', text: firstText },
  ]);
  expect(initialCopy.drafts).toEqual(initialCopy.documents);
  const review = reviewPost(commit, firstText);
  await preview(page, first);
  await button(page, 'Cancel').click();
  await expect(saveDialog(page)).not.toBeVisible();
  expect(posts).toEqual([review]);

  await preview(page, first);
  expect(posts).toEqual([review, review]);
  await confirmSave(page, firstCommit);
  expect((await downloadProject(page)).bundle).toEqual(initialCopy);
  await rejectLocalChange(page, 'Change only one part name');
  expect(posts).toEqual([review, review, commitPost(1)]);

  await apply(page, secondText, second.newName);
  await expectPart(page, first.newName);
  const nextCopy = (await downloadProject(page)).bundle;
  expect(nextCopy.documents).toEqual([
    { name: 'generated.sysml', text: secondText },
  ]);
  expect(nextCopy.drafts).toEqual(nextCopy.documents);
  await preview(page, second);
  await confirmSave(page, secondCommit);
  await expect(source).toHaveSource(secondText);
  expect((await downloadProject(page)).bundle).toEqual(nextCopy);
  expect(posts).toEqual([
    review,
    review,
    commitPost(1),
    reviewPost(firstCommit, secondText),
    commitPost(2),
  ]);
});

test('Flexo refuses two simultaneous part renames before requesting a review', async ({
  page,
}) => {
  const { secondText, posts } = await openDrawing(page);
  await apply(page, secondText, second.newName);
  await expectPart(page, first.newName);
  await rejectLocalChange(page, 'Change only one part name');
  expect((await downloadProject(page)).bundle.documents).toEqual([
    { name: 'generated.sysml', text: secondText },
  ]);
  expect(posts).toEqual([]);
});

for (const [outcome, scenario, message] of [
  ['stale', 'stale second commit', 'The Flexo branch has changed'],
  ['busy', 'busy branch', 'Another save is in progress on this Flexo branch'],
  ['lost', 'lost second commit response', 'The save outcome is unknown'],
] as const) {
  test(`Flexo protects both local edits after a ${scenario}`, async ({
    page,
  }) => {
    const { source, firstText, secondText, posts } = await openDrawing(page, {
      failure: outcome,
    });
    await apply(page, firstText, first.newName);
    await preview(page, first);
    await confirmSave(page, firstCommit);
    await apply(page, secondText, second.newName);
    const before = await downloadProject(page);
    await preview(page, second);
    const confirm = button(page, 'Confirm rename');
    await confirm.click();
    await expect(saveDialog(page).getByRole('alert')).toContainText(message);
    const compare = button(page, 'Compare with Flexo');
    if (outcome === 'lost') {
      await expect(compare).toHaveCount(0);
    } else {
      const remote = firstText.replace('part label :', 'part serverLabel :');
      let reads = 0;
      await page.route('**/flexo-api/**/snapshot', async (route) => {
        const req = route.request();
        expect(req.method()).toBe('GET');
        expect(req.postData()).toBeNull();
        expect(req.headers()['x-flexo-client']).toBe('editor');
        expect(new URL(req.url()).pathname).toBe(
          `/flexo-api/projects/${project}/branches/${branch}/snapshot`,
        );
        reads++;
        const mismatch = outcome === 'stale' && reads === 1;
        const unchanged = outcome === 'busy' && reads === 1;
        await route.fulfill({
          json: {
            project,
            branch: mismatch ? project : branch,
            commit: unchanged
              ? firstCommit
              : reads === 3
                ? thirdCommit
                : secondCommit,
            text: mismatch
              ? 'hidden source'
              : unchanged
                ? firstText
                : reads === 3
                  ? secondText
                  : remote,
            count: 19,
            pages: 1,
          },
        });
      });
      const dialog = saveDialog(page);
      await compare.click();
      if (outcome === 'stale') {
        await expect(dialog).toContainText(
          'Could not load a matching Flexo snapshot',
        );
        await expect(dialog).not.toContainText('hidden source');
      } else {
        await expect(dialog).toContainText('still at the base commit');
        await page.setViewportSize({ width: 390, height: 844 });
      }
      await button(page, 'Refresh comparison').click();
      const localSide = dialog.getByRole('region', { name: 'Local draft' });
      const serverSide = dialog.getByRole('region', { name: 'Flexo source' });
      await expect(localSide).toContainText('part spot : Dot;');
      await expect(serverSide).toContainText('part serverLabel : Dot;');
      await expect(serverSide).toContainText(secondCommit.slice(0, 8));
      await expect(dialog).toContainText(
        'Formatting and qualified names may differ.',
      );
      await expect(dialog).not.toContainText('still at the base commit');
      expect(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      ).toBe(true);
      await button(page, 'Show full source').click();
      await expect(localSide).toContainText('package Drawing');
      await expect(serverSide).toContainText('package Drawing');
      await expect(confirm).toBeDisabled();
      await expect(
        localSide.getByText('part spot : Dot;', { exact: true }),
      ).toHaveText('part spot : Dot;');
      await expect(
        serverSide.getByText('part serverLabel : Dot;', { exact: true }),
      ).toHaveText('part serverLabel : Dot;');
      await button(page, 'Show differing range').click();
      await expect(serverSide).not.toContainText('package Drawing');
      expect(reads).toBe(2);
      await button(page, 'Refresh comparison').click();
      await expect(dialog).toContainText('The source text matches');
      await expect(serverSide).toContainText('part spot : Dot;');
      await expect(localSide).toContainText('part spot : Dot;');
      await expect(confirm).toBeDisabled();
      expect(reads).toBe(3);
      if (outcome === 'busy')
        await page.setViewportSize({ width: 1440, height: 900 });
    }
    await expect(confirm).toBeDisabled();
    await button(page, 'Cancel').click();
    await expect(button(page, 'Save to Flexo')).toBeDisabled();
    await expect(page.getByRole('banner')).toContainText(
      firstCommit.slice(0, 8),
    );
    await expect(source).toHaveSource(secondText);
    await expectPart(page, first.newName);
    await expectPart(page, second.newName);
    const local = await downloadProject(page);
    expect(local.bundle).toEqual(before.bundle);
    if (outcome !== 'lost') {
      const choice = page.waitForEvent('filechooser');
      await button(page, 'Open').click();
      const chooser = await choice;
      await chooser.setFiles({
        name: 'drawing.sysml-project.json',
        mimeType: 'application/json',
        buffer: local.buffer,
      });
      await expect(button(page, 'Save to Flexo')).toHaveCount(0);
      await expectPart(page, first.newName);
      await expectPart(page, second.newName);
      expect((await downloadProject(page)).bundle).toEqual(local.bundle);
    }
    expect(posts).toEqual([
      reviewPost(commit, firstText),
      commitPost(0),
      reviewPost(firstCommit, secondText),
      commitPost(1),
    ]);
  });
}

function appendPart(text: string) {
  return text.replace(
    '        part label : Dot;',
    '        part label : Dot;\n        part extraDot : Dot;',
  );
}

test('Flexo confirms one added part and then renames that same element at the new commit', async ({
  page,
}) => {
  const { source, text, posts } = await openDrawing(page, {
    canAppend: true,
    reviews: [addition, renameAdded],
  });
  const added = appendPart(text);
  await apply(page, added, addition.newName);
  await preview(page, addition);
  const review = reviewPost(commit, added);
  expect(posts).toEqual([review]);
  await confirmSave(page, firstCommit, 'Confirm addition');
  await expect(source).toHaveSource(added);
  expect((await downloadProject(page)).bundle.documents).toEqual([
    { name: 'generated.sysml', text: added },
  ]);

  const renamed = added.replace('part extraDot :', 'part anchorPoint :');
  await apply(page, renamed, renameAdded.newName);
  await preview(page, renameAdded);
  await confirmSave(page, secondCommit);
  await expect(source).toHaveSource(renamed);
  await expectPart(page, 'mark');
  await expectPart(page, 'label');
  await expectPart(page, renameAdded.newName);
  await expect(
    page.getByRole('group', { name: 'part extraDot : Dot', exact: true }),
  ).toHaveCount(0);
  const { bundle } = await downloadProject(page);
  expect(bundle.documents).toEqual([
    { name: 'generated.sysml', text: renamed },
  ]);
  expect(bundle.drafts).toEqual(bundle.documents);
  expect(posts).toEqual([
    review,
    commitPost(0),
    reviewPost(firstCommit, renamed),
    commitPost(1),
  ]);
});

test('a rename-only Flexo checkout keeps an appended part local without requesting a review', async ({
  page,
}) => {
  const { text, posts } = await openDrawing(page);
  const added = appendPart(text);
  await apply(page, added, addition.newName);
  await rejectLocalChange(page, 'Change only one part name');
  expect((await downloadProject(page)).bundle.documents).toEqual([
    { name: 'generated.sysml', text: added },
  ]);
  expect(posts).toEqual([]);
});

test('Flexo rejects a rename review returned for an addition even with a matching new name', async ({
  page,
}) => {
  const { text, posts } = await openDrawing(page, {
    canAppend: true,
    reviews: [{ ...addition, oldName: 'mark', oldType: 'Dot' }],
  });
  const added = appendPart(text);
  await apply(page, added, addition.newName);
  await rejectLocalChange(page, 'The Flexo review does not match this change.');
  await expect(page.getByRole('banner')).toContainText(commit.slice(0, 8));
  await expectPart(page, 'mark');
  await expectPart(page, addition.newName);
  expect((await downloadProject(page)).bundle.documents).toEqual([
    { name: 'generated.sysml', text: added },
  ]);
  expect(posts).toEqual([reviewPost(commit, added)]);
});

async function editDrawing(
  page: Page,
  change: Review,
  keyboardTrigger = false,
) {
  const edit = button(page, 'Edit drawing');
  await expect(edit).toBeEnabled();
  await expect(edit).toBeInViewport({ ratio: 1 });
  if (keyboardTrigger) {
    await edit.focus();
    await page.keyboard.press('Enter');
  } else await edit.click();
  const dialog = page.getByRole('dialog', {
    name: 'Edit drawing',
    exact: true,
  });
  await expect(dialog).toBeInViewport({ ratio: 1 });
  const part = dialog.getByRole('combobox', { name: 'Part', exact: true });
  await part.selectOption({ label: change.oldName ?? 'Add part' });
  const type = dialog.getByRole('combobox', { name: 'Part type', exact: true });
  if (change.oldName === null) {
    await expect(type).toHaveValue('Dot');
    if (change.newType !== 'Dot')
      await type.selectOption({ label: change.newType });
  } else await expect(type).toHaveValue(change.newType);
  await dialog
    .getByRole('textbox', { name: 'Part name', exact: true })
    .fill(change.newName);
  if (change.oldName !== null) await expect(type).toBeDisabled();
  await dialog
    .getByRole('button', { name: 'Review source', exact: true })
    .click();
  const review = page.getByRole('dialog', {
    name: 'Review source change',
    exact: true,
  });
  await expect(review).toContainText(
    `part ${change.newName} : Drawing::${change.newType};`,
  );
  await review
    .getByRole('button', { name: 'Apply change', exact: true })
    .click();
  await expect(review).not.toBeVisible();
  await expectPart(page, change.newName, `Drawing::${change.newType}`);
  await expect(edit).toBeDisabled();
}

for (const width of [1440, 390]) {
  test(`Flexo drawing controls create and rename a typed part with source undo and redo at ${width}px`, async ({
    page,
  }) => {
    const narrow = width === 390;
    await page.setViewportSize({ width, height: narrow ? 844 : 900 });
    const type = narrow ? 'Dot' : 'Ring';
    const create: Review = {
      ...addition,
      newName: `extra${type}`,
      newType: type,
    };
    const rename: Review = {
      ...renameAdded,
      oldName: create.newName,
      oldType: type,
      newType: type,
    };
    const { source, text, posts } = await openDrawing(page, {
      canAppend: true,
      canRetype: true,
      reviews: [create, rename],
    });
    if (narrow) {
      await button(page, 'Appearance').click();
      const appearance = page.getByRole('dialog', {
        name: 'Appearance',
        exact: true,
      });
      await appearance
        .getByLabel('Theme', { exact: true })
        .selectOption('dark');
      await appearance
        .getByRole('button', { name: 'Done', exact: true })
        .click();
      await expect(appearance).not.toBeVisible();
    }
    const edit = button(page, 'Edit drawing');
    const save = button(page, 'Save to Flexo');
    await expect(save).toBeInViewport({ ratio: 1 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);

    await editDrawing(page, create);
    const added = appendPart(text).replace(
      'part extraDot : Dot;',
      `part ${create.newName} : Drawing::${type};`,
    );
    await expect(source).toHaveSource(added);
    const created = (await downloadProject(page)).bundle;
    expect(created.documents).toEqual([
      { name: 'generated.sysml', text: added },
    ]);
    expect(created.drafts).toEqual(created.documents);
    expect(posts).toEqual([]);
    await preview(page, create);
    expect(posts).toEqual([reviewPost(commit, added)]);
    await confirmSave(page, firstCommit, 'Confirm addition');

    await editDrawing(page, rename, narrow);
    const renamed = added.replace(
      `part ${create.newName} :`,
      `part ${rename.newName} :`,
    );
    if (narrow) {
      // Reading the source moves focus and would hide an overlapping tooltip.
      await expect(edit).toBeFocused();
      const downloaded = (await downloadProject(page)).bundle;
      expect(downloaded.documents).toEqual([
        { name: 'generated.sysml', text: renamed },
      ]);
      expect(downloaded.drafts).toEqual(downloaded.documents);
    }
    await expect(source).toHaveSource(renamed);
    await button(page, 'Undo source').click();
    await expectPart(page, create.newName, `Drawing::${type}`);
    await expect(source).toHaveSource(added);
    await expect(edit).toBeEnabled();
    await button(page, 'Redo source').click();
    await expectPart(page, rename.newName, `Drawing::${type}`);
    await expect(source).toHaveSource(renamed);
    await expect(edit).toBeDisabled();
    expect(posts).toEqual([reviewPost(commit, added), commitPost(0)]);

    await preview(page, rename);
    await confirmSave(page, secondCommit);
    await expect(edit).toBeEnabled();
    await expectPart(page, 'mark');
    await expectPart(page, 'label');
    const local = (await downloadProject(page)).bundle;
    expect(local.documents).toEqual([
      { name: 'generated.sysml', text: renamed },
    ]);
    expect(local.drafts).toEqual(local.documents);
    expect(posts).toEqual([
      reviewPost(commit, added),
      commitPost(0),
      reviewPost(firstCommit, renamed),
      commitPost(1),
    ]);
  });
}

const typeChanges = { canAppend: true, canRetype: true } as const;

async function expectNoTyping(page: Page, name: string, type: PartType) {
  await expect(
    page
      .getByRole('region', { name: 'Diagram', exact: true })
      .getByRole('group', { name: `typing : ${name} to ${type}`, exact: true }),
  ).toHaveCount(0);
}

test('Flexo changes a single typing relationship in both directions while preserving part identity', async ({
  page,
}) => {
  const { source, text, posts } = await openDrawing(page, {
    ...typeChanges,
    reviews: [retype, typeBack],
  });
  const ring = text.replace('part mark : Dot;', 'part mark : Ring;');
  await apply(page, ring, 'mark', 'Ring');
  await expectNoTyping(page, 'mark', 'Dot');
  await expectPart(page, 'label');
  await preview(page, retype);
  const review = reviewPost(commit, ring);
  expect(posts).toEqual([review]);
  await confirmSave(page, firstCommit, 'Confirm type change');
  await expect(source).toHaveSource(ring);
  expect((await downloadProject(page)).bundle.documents).toEqual([
    { name: 'generated.sysml', text: ring },
  ]);

  const qualified = ring.replace(
    'part mark : Ring;',
    'part mark : Drawing::Dot;',
  );
  await apply(page, qualified, 'mark', 'Drawing::Dot');
  await expectNoTyping(page, 'mark', 'Ring');
  await expectPart(page, 'label');
  await preview(page, typeBack);
  await confirmSave(page, secondCommit, 'Confirm type change');
  await expect(source).toHaveSource(qualified);
  const { bundle } = await downloadProject(page);
  expect(bundle.documents).toEqual([
    { name: 'generated.sysml', text: qualified },
  ]);
  expect(bundle.drafts).toEqual(bundle.documents);
  expect(posts).toEqual([
    review,
    commitPost(0),
    reviewPost(firstCommit, qualified),
    commitPost(1),
  ]);
});

test('Flexo refuses a rename and a type change on the same line before requesting a review', async ({
  page,
}) => {
  const { text, posts } = await openDrawing(page, typeChanges);
  const mixed = text.replace('part mark : Dot;', 'part renamed : Ring;');
  await apply(page, mixed, 'renamed', 'Ring');
  await rejectLocalChange(
    page,
    'Rename one part, change one part type or append one part to Canvas before saving.',
  );
  expect((await downloadProject(page)).bundle.documents).toEqual([
    { name: 'generated.sysml', text: mixed },
  ]);
  expect(posts).toEqual([]);
});

test('Flexo rejects a review with reversed types even when the part and commit match', async ({
  page,
}) => {
  const { text, posts } = await openDrawing(page, {
    ...typeChanges,
    reviews: [{ ...retype, oldType: 'Ring', newType: 'Dot' }],
  });
  const ring = text.replace('part mark : Dot;', 'part mark : Ring;');
  await apply(page, ring, 'mark', 'Ring');
  await rejectLocalChange(page, 'The Flexo review does not match this change.');
  await expect(page.getByRole('banner')).toContainText(commit.slice(0, 8));
  await expectPart(page, 'mark', 'Ring');
  expect((await downloadProject(page)).bundle.documents).toEqual([
    { name: 'generated.sysml', text: ring },
  ]);
  expect(posts).toEqual([reviewPost(commit, ring)]);
});

test('Edit drawing stages a type change as a local draft before applying and confirming it separately', async ({
  page,
}) => {
  const change: Review = {
    ...retype,
    element: second.element,
    oldName: 'label',
    newName: 'label',
  };
  const { source, text, posts } = await openDrawing(page, {
    ...typeChanges,
    reviews: [change],
  });
  const ring = text.replace('part label : Dot;', 'part label : Ring;');
  const edit = button(page, 'Edit drawing');
  await edit.click();
  const dialog = page.getByRole('dialog', {
    name: 'Edit drawing',
    exact: true,
  });
  await dialog
    .getByRole('combobox', { name: 'Part', exact: true })
    .selectOption('label');
  const type = dialog.getByRole('combobox', { name: 'Part type', exact: true });
  const name = dialog.getByRole('textbox', { name: 'Part name', exact: true });
  await expect(type).toHaveValue('Dot');
  await type.selectOption('Ring');
  await expect(name).toBeDisabled();
  await type.selectOption('Dot');
  await expect(name).toBeEnabled();
  await type.selectOption('Ring');
  await dialog
    .getByRole('button', { name: 'Prepare type change', exact: true })
    .click();
  await expect(dialog).not.toBeVisible();
  await expect(source).toHaveSource(ring);
  await expect(button(page, 'Apply source')).toBeEnabled();
  await expect(edit).toBeDisabled();
  await expectPart(page, 'label', 'Dot');
  await expectNoTyping(page, 'label', 'Ring');

  const pending = (await downloadProject(page)).bundle;
  expect(pending.documents).toEqual([{ name: 'generated.sysml', text }]);
  expect(pending.drafts).toEqual([{ name: 'generated.sysml', text: ring }]);
  await rejectLocalChange(page, 'Apply or discard your draft');
  expect(posts).toEqual([]);

  await button(page, 'Apply source').click();
  await expectPart(page, 'label', 'Ring');
  await expectNoTyping(page, 'label', 'Dot');
  await expectPart(page, 'mark', 'Dot');
  expect(posts).toEqual([]);
  await preview(page, change);
  const review = reviewPost(commit, ring);
  expect(posts).toEqual([review]);
  await confirmSave(page, firstCommit, 'Confirm type change');
  await expect(edit).toBeEnabled();
  const saved = (await downloadProject(page)).bundle;
  expect(saved.documents).toEqual(pending.drafts);
  expect(saved.drafts).toEqual(saved.documents);
  expect(posts).toEqual([review, commitPost(0)]);
});

const extendedDrawing = { ...typeChanges, canExtend: true } as const;

function addFrame(text: string) {
  return text.replace(/\n}\n$/, '\n    part def Frame;\n}\n');
}

function definitionNode(page: Page, name: string) {
  return page
    .getByRole('region', { name: 'Diagram', exact: true })
    .getByRole('group', { name: `part def ${name}`, exact: true });
}

async function editStructure(page: Page, action: string, owner?: string) {
  await button(page, 'Edit drawing').click();
  const dialog = page.getByRole('dialog', {
    name: 'Edit drawing',
    exact: true,
  });
  const select = (name: string) =>
    dialog.getByRole('combobox', { name, exact: true });
  const input = (name: string) =>
    dialog.getByRole('textbox', { name, exact: true });
  await select('Action').selectOption({ label: action });
  if (owner) {
    if (action !== 'Change attribute')
      await select('Owner').selectOption({ label: owner });
    await expect(select('Owner')).toHaveValue(owner);
  }
  return { select, input };
}

async function applyPrepared(page: Page, action: string, text: string) {
  await button(page, action).click();
  await expect(
    page.getByRole('textbox', { name: 'SysML source', exact: true }),
  ).toHaveSource(text);
  await expect(button(page, 'Edit drawing')).toBeDisabled();
  const controls = page.getByRole('group', {
    name: 'Source actions',
    exact: true,
  });
  await expect(controls).toContainText('Draft not applied');
  await button(page, 'Apply source').click();
  await expect(controls).toContainText('Source applied');
}

test('Flexo structure creates a definition, adds a typed Canvas part and retypes another to that definition', async ({
  page,
}) => {
  const definition: Review = {
    ...addition,
    kind: 'definition',
    owner: 'Drawing',
    newName: 'Frame',
    newType: 'Frame',
  };
  const border: Review = {
    ...addition,
    kind: 'addition',
    owner: 'Canvas',
    commit: firstCommit,
    element: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    newName: 'border',
    newType: 'Frame',
  };
  const mark: Review = {
    ...retype,
    kind: 'retype',
    owner: 'Canvas',
    commit: secondCommit,
    newType: 'Frame',
  };
  const { text, posts, source } = await openDrawing(page, {
    ...extendedDrawing,
    reviews: [definition, border, mark],
  });
  const defined = addFrame(text);
  const create = await editStructure(page, 'Add part definition');
  const name = create.input('Definition name');
  await name.fill('Dot');
  await expect(button(page, 'Prepare definition')).toBeDisabled();
  await name.fill('Frame');
  await applyPrepared(page, 'Prepare definition', defined);
  await expect(definitionNode(page, 'Frame')).toBeVisible();
  expect(posts).toEqual([]);
  await preview(page, definition);
  expect(posts).toEqual([reviewPost(commit, defined)]);
  await confirmSave(page, firstCommit, 'Confirm definition');

  await editDrawing(page, border);
  const used = defined.replace(
    '        part label : Dot;',
    '        part label : Dot;\n        part border : Drawing::Frame;',
  );
  await expect(source).toHaveSource(used);
  await preview(page, border);
  await confirmSave(page, secondCommit, 'Confirm addition');

  const edit = await editStructure(page, 'Edit parts', 'Canvas');
  await edit.select('Part').selectOption('mark');
  await edit.select('Part type').selectOption('Frame');
  const updated = used.replace('part mark : Dot;', 'part mark : Frame;');
  await applyPrepared(page, 'Prepare type change', updated);
  await expectPart(page, 'mark', 'Frame');
  await expectNoTyping(page, 'mark', 'Dot');
  await expectPart(page, 'border', 'Drawing::Frame');
  await expectPart(page, 'label');
  await preview(page, mark);
  await confirmSave(page, thirdCommit, 'Confirm type change');
  const { bundle } = await downloadProject(page);
  expect(bundle.documents).toEqual([
    { name: 'generated.sysml', text: updated },
  ]);
  expect(bundle.drafts).toEqual(bundle.documents);
  expect(posts).toEqual([
    reviewPost(commit, defined),
    commitPost(0),
    reviewPost(firstCommit, used),
    commitPost(1),
    reviewPost(secondCommit, updated),
    commitPost(2),
  ]);
});

const corner: Review = {
  ...addition,
  kind: 'addition',
  owner: 'Frame',
  newName: 'corner',
};

function withCorner(text: string) {
  return text.replace(
    '    part def Frame;',
    '    part def Frame {\n        part corner : Drawing::Dot;\n    }',
  );
}

test('Flexo structure adds a nested part and a numeric attribute, then changes its value to zero', async ({
  page,
}) => {
  const size: Review = {
    ...addition,
    kind: 'attribute',
    owner: 'Frame',
    commit: firstCommit,
    element: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    newName: 'size',
    newType: '1',
  };
  const zero: Review = {
    ...size,
    kind: 'value',
    commit: secondCommit,
    oldName: 'size',
    oldType: '1',
    newType: '0',
  };
  const { text, posts } = await openDrawing(page, {
    ...extendedDrawing,
    fixture: 'frame',
    reviews: [corner, size, zero],
  });
  const nested = withCorner(text);
  const part = await editStructure(page, 'Edit parts', 'Frame');
  await expect(
    part
      .select('Part type')
      .getByRole('option', { name: 'Frame', exact: true }),
  ).toHaveCount(0);
  await part.select('Part type').selectOption('Dot');
  await part.input('Part name').fill('corner');
  await applyPrepared(page, 'Prepare part', nested);
  await expectPart(page, 'corner', 'Drawing::Dot', 'Frame');
  expect(posts).toEqual([]);
  await preview(page, corner);
  await confirmSave(page, firstCommit, 'Confirm addition');

  const attribute = await editStructure(page, 'Add attribute', 'Frame');
  await attribute.input('Attribute name').fill('size');
  const value = attribute.input('Attribute value');
  await value.fill('1000000');
  await expect(
    page
      .getByRole('dialog', { name: 'Edit drawing', exact: true })
      .getByRole('alert'),
  ).toContainText('Use a whole number from 0 to 999999.');
  await expect(button(page, 'Prepare attribute')).toBeDisabled();
  await value.fill('1');
  const created = nested.replace(
    '        part corner : Drawing::Dot;',
    '        part corner : Drawing::Dot;\n        attribute size = 1;',
  );
  await applyPrepared(page, 'Prepare attribute', created);
  await expect(definitionNode(page, 'Frame')).toContainText(
    'size : DataValue = 1',
  );
  await preview(page, size);
  await confirmSave(page, secondCommit, 'Confirm attribute');

  const edit = await editStructure(page, 'Change attribute', 'Frame');
  await expect(edit.select('Attribute')).toHaveValue('size');
  const next = edit.input('Attribute value');
  await expect(next).toHaveValue('1');
  await next.fill('0');
  const updated = created.replace('attribute size = 1;', 'attribute size = 0;');
  await applyPrepared(page, 'Prepare value change', updated);
  await expect(definitionNode(page, 'Frame')).toContainText(
    'size : DataValue = 0',
  );
  await expectPart(page, 'corner', 'Drawing::Dot', 'Frame');
  await preview(page, zero);
  await confirmSave(page, thirdCommit, 'Confirm value change');
  const { bundle } = await downloadProject(page);
  expect(bundle.documents).toEqual([
    { name: 'generated.sysml', text: updated },
  ]);
  expect(bundle.drafts).toEqual(bundle.documents);
  expect(posts).toEqual([
    reviewPost(commit, nested),
    commitPost(0),
    reviewPost(firstCommit, created),
    commitPost(1),
    reviewPost(secondCommit, updated),
    commitPost(2),
  ]);
});

test('Flexo structure rejects a nested addition reviewed for the wrong owner and retains the local part', async ({
  page,
}) => {
  const { text, source, posts } = await openDrawing(page, {
    ...extendedDrawing,
    fixture: 'frame',
    reviews: [{ ...corner, owner: 'Canvas' }],
  });
  const nested = withCorner(text);
  await fillSource(source, nested);
  await button(page, 'Apply source').click();
  await expectPart(page, 'corner', 'Drawing::Dot', 'Frame');
  await rejectLocalChange(page, 'The Flexo review does not match this change.');
  await expect(page.getByRole('banner')).toContainText(commit.slice(0, 8));
  expect((await downloadProject(page)).bundle.documents).toEqual([
    { name: 'generated.sysml', text: nested },
  ]);
  expect(posts).toEqual([reviewPost(commit, nested)]);
});

test('Flexo structure stays local without the extension capability', async ({
  page,
}) => {
  const { text, source, posts } = await openDrawing(page, typeChanges);
  await button(page, 'Edit drawing').click();
  const dialog = page.getByRole('dialog', {
    name: 'Edit drawing',
    exact: true,
  });
  await expect(
    dialog.getByRole('combobox', { name: 'Part', exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole('combobox', { name: 'Action', exact: true }),
  ).toHaveCount(0);
  await button(page, 'Cancel').click();
  const defined = addFrame(text);
  await fillSource(source, defined);
  await button(page, 'Apply source').click();
  await expect(definitionNode(page, 'Frame')).toBeVisible();
  await rejectLocalChange(
    page,
    'Rename one part, change one part type or append one part to Canvas before saving.',
  );
  expect((await downloadProject(page)).bundle.documents).toEqual([
    { name: 'generated.sysml', text: defined },
  ]);
  expect(posts).toEqual([]);
});

test('Flexo structure starts from an empty Garden root and owns the first qualified part and attribute in Plot', async ({
  page,
}) => {
  const tree: Review = {
    ...addition,
    kind: 'definition',
    owner: 'Garden',
    newName: 'Tree',
    newType: 'Tree',
  };
  const oak: Review = {
    ...addition,
    commit: firstCommit,
    element: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    kind: 'addition',
    owner: 'Plot',
    newName: 'oak',
    newType: 'Tree',
  };
  const height: Review = {
    ...oak,
    commit: secondCommit,
    element: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    kind: 'attribute',
    newName: 'height',
    newType: '12',
  };
  const { text, posts } = await openDrawing(page, {
    ...extendedDrawing,
    fixture: 'garden',
    reviews: [tree, oak, height],
  });
  const defined = text.replace(
    '    part def Plot;',
    '    part def Plot;\n    part def Tree;',
  );
  const create = await editStructure(page, 'Add part definition');
  await create.input('Definition name').fill('Tree');
  await applyPrepared(page, 'Prepare definition', defined);
  await expect(definitionNode(page, 'Tree')).toBeVisible();
  expect(posts).toEqual([]);
  await preview(page, tree);
  await confirmSave(page, firstCommit, 'Confirm definition');

  const part = await editStructure(page, 'Edit parts', 'Plot');
  await expect(part.select('Part type')).toHaveValue('Tree');
  await part.input('Part name').fill('oak');
  const planted = defined.replace(
    'Plot;',
    'Plot {\n        part oak : Garden::Tree;\n    }',
  );
  await applyPrepared(page, 'Prepare part', planted);
  await expectPart(page, 'oak', 'Garden::Tree', 'Plot');
  await preview(page, oak);
  await confirmSave(page, secondCommit, 'Confirm addition');

  const attribute = await editStructure(page, 'Add attribute', 'Plot');
  await attribute.input('Attribute name').fill('height');
  await attribute.input('Attribute value').fill('12');
  const measured = planted.replace(
    'Garden::Tree;',
    'Garden::Tree;\n        attribute height = 12;',
  );
  await applyPrepared(page, 'Prepare attribute', measured);
  await expect(definitionNode(page, 'Plot')).toContainText(
    'height : DataValue = 12',
  );
  await expectPart(page, 'oak', 'Garden::Tree', 'Plot');
  await preview(page, height);
  await confirmSave(page, thirdCommit, 'Confirm attribute');
  const { bundle } = await downloadProject(page);
  expect(bundle.documents).toEqual([
    { name: 'generated.sysml', text: measured },
  ]);
  expect(bundle.drafts).toEqual(bundle.documents);
  expect(posts).toEqual([
    reviewPost(commit, defined),
    commitPost(0),
    reviewPost(firstCommit, planted),
    commitPost(1),
    reviewPost(secondCommit, measured),
    commitPost(2),
  ]);
});
async function rejectedTransfer(
  page: Page,
  mode: 'conflict' | 'independent' | 'same' | 'successive',
  fail = false,
) {
  const change: Review = { ...first, kind: 'rename', owner: 'Canvas' };
  const next = {
    ...change,
    commit: firstCommit,
    oldName:
      mode === 'conflict' || mode === 'successive' ? 'remoteMark' : 'mark',
  };
  const { text, firstText, source, posts } = await openDrawing(page, {
    canAppend: true,
    canRetype: true,
    canExtend: true,
    canResolve: true,
    reviews: [change, next],
  });
  const competing = text.replace('part mark :', 'part remoteMark :');
  const intermediate =
    mode === 'successive'
      ? [{ commit: thirdCommit, text: competing }]
      : undefined;
  const relabel = (s: string) =>
    s.replace('part label :', 'part remoteLabel :');
  const remote = {
    same: firstText,
    conflict: competing,
    independent: relabel(text),
    successive: relabel(competing),
  }[mode];
  const result =
    mode === 'independent' || mode === 'successive'
      ? relabel(firstText)
      : firstText;
  const ticket = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const current = { project, branch, commit: firstCommit };
  const notation = remote.replaceAll(' : Dot;', ' : Drawing::Dot;');
  await page.route('**/flexo-api/**/snapshot', (route) =>
    route.fulfill({
      json: { ...current, text: notation, count: 19, pages: 7 },
    }),
  );
  let saves = 0;
  await page.route('**/flexo-api/commit', (route) => {
    posts.push({
      path: '/flexo-api/commit',
      body: route.request().postDataJSON(),
    });
    return saves++ === 0
      ? route.fulfill({ status: 412, json: { error: 'Branch moved' } })
      : route.fulfill({ json: { commit: secondCommit } });
  });
  const requests: string[] = [];
  await page.route('**/flexo-api/transfer/*', (route) => {
    const req = route.request();
    expect(req.method()).toBe('POST');
    expect(req.headers()['x-flexo-client']).toBe('editor');
    const action = new URL(req.url()).pathname.split('/').pop()!;
    requests.push(action);
    if (action === 'check') {
      expect(req.postDataJSON()).toEqual({
        ...current,
        base: commit,
        ticket: tickets[0],
      });
      return route.fulfill({
        json: {
          ...current,
          base: commit,
          ticket,
          notation,
          text: remote,
          local: firstText,
          intermediate,
          transfer: {
            kind: mode === 'successive' ? 'conflict' : mode,
            text: result,
          },
        },
      });
    }
    expect(req.postDataJSON()).toEqual({ project, branch, ticket });
    if (fail) return route.fulfill({ status: 409, json: { error: 'private' } });
    return route.fulfill({ json: { ...current, ticket } });
  });
  await apply(page, firstText, change.newName);
  await preview(page, change);
  await button(page, 'Confirm rename').click();
  await button(page, 'Compare with Flexo').click();
  await button(page, 'Check transfer').click();
  await expect(button(page, 'Use Flexo source')).toBeVisible();
  await expect(saveDialog(page)).toContainText('verified editable source');
  await expect(saveDialog(page)).not.toContainText('Drawing::Dot');
  expect(requests).toEqual(['check']);
  expect(posts).toEqual([reviewPost(commit, firstText), commitPost(0)]);
  return { source, firstText, remote, result, next, posts, requests };
}

test('transfer an independent edit as a draft and require another review before writing', async ({
  page,
}) => {
  const { source, result, next, posts, requests } = await rejectedTransfer(
    page,
    'independent',
  );
  await expect(saveDialog(page)).toContainText('different');
  await button(page, 'Keep my change').click();
  await expect(saveDialog(page)).not.toBeVisible();
  await expect(source).toHaveSource(result);
  await expectPart(page, 'label');
  expect(requests).toEqual(['check', 'accept']);
  expect(posts).toHaveLength(2);
  await button(page, 'Apply source').click();
  await expectPart(page, 'remoteLabel');
  await expectPart(page, 'pointMarker');
  await preview(page, next);
  expect(posts.at(-1)).toEqual(reviewPost(firstCommit, result));
  await confirmSave(page, secondCommit);
  expect(posts.at(-1)).toEqual(commitPost(1));
});

test('transfer offers an explicit choice on the same field and can keep the server source locally', async ({
  page,
}) => {
  const { source, remote, posts } = await rejectedTransfer(page, 'conflict');
  await expect(saveDialog(page)).toContainText('same field');
  await button(page, 'Use Flexo source').click();
  await expect(source).toHaveSource(remote);
  await expectPart(page, 'pointMarker');
  await button(page, 'Apply source').click();
  await expectPart(page, 'remoteMark');
  expect(posts).toHaveLength(2);
});

test('transfer recognizes identical changes without creating another commit', async ({
  page,
}) => {
  const { source, remote, posts } = await rejectedTransfer(page, 'same');
  await expect(button(page, 'Keep my change')).toHaveCount(0);
  await button(page, 'Use Flexo source').click();
  await expect(page.getByRole('banner')).toContainText(firstCommit.slice(0, 8));
  await expect(source).toHaveSource(remote);
  await expect(button(page, 'Apply source')).toBeDisabled();
  expect(posts).toHaveLength(2);
});

test('a stale transfer acceptance keeps the original draft and prevents another save', async ({
  page,
}) => {
  const { source, firstText, requests, posts } = await rejectedTransfer(
    page,
    'conflict',
    true,
  );
  await button(page, 'Keep my change').click();
  await expect(saveDialog(page)).toContainText('Could not confirm');
  await expect(button(page, 'Keep my change')).toHaveCount(0);
  await button(page, 'Cancel').click();
  await expect(source).toHaveSource(firstText);
  await expect(page.getByRole('banner')).toContainText(commit.slice(0, 8));
  await expect(button(page, 'Save to Flexo')).toHaveCount(0);
  await expect(button(page, 'Resolve conflict')).toBeEnabled();
  expect(requests).toEqual(['check', 'accept']);
  expect(posts).toHaveLength(2);
});
test('transfer stays available after Escape and requires another comparison before acceptance', async ({
  page,
}) => {
  const { source, firstText, requests, posts, next } = await rejectedTransfer(
    page,
    'conflict',
  );
  await page.keyboard.press('Escape');
  const resolve = button(page, 'Resolve conflict');
  await expect(resolve).toBeFocused({ timeout: 5000 });
  await expect(button(page, 'Save to Flexo')).toHaveCount(0);
  await expect(source).toHaveSource(firstText);
  const original = await downloadProject(page);
  await resolve.focus();
  await page.keyboard.press('Enter');
  await expect(button(page, 'Keep my change')).toHaveCount(0);
  await button(page, 'Compare with Flexo').click();
  await button(page, 'Check transfer').click();
  await expect(button(page, 'Keep my change')).toBeVisible();
  await button(page, 'Keep my change').click();
  await expect(source).toHaveSource(firstText);
  await expect(source).toBeFocused();
  expect((await downloadProject(page)).bundle).toEqual(original.bundle);
  expect(requests).toEqual(['check', 'check', 'accept']);
  expect(posts).toHaveLength(2);
  await preview(page, next);
  expect(posts.at(-1)).toEqual(reviewPost(firstCommit, firstText));
  await confirmSave(page, secondCommit);
  expect(posts.at(-1)).toEqual(commitPost(1));
});
test('transfer keeps an early conflict visible after a later independent commit and preserves source history', async ({
  page,
}) => {
  const { source, result, firstText, posts, next } = await rejectedTransfer(
    page,
    'successive',
  );
  await expect(saveDialog(page)).toContainText('Checked 2 commits.');
  await expect(saveDialog(page)).toContainText('same field');
  await saveDialog(page)
    .getByText('Preview with my change', { exact: true })
    .click();
  await expect(
    saveDialog(page).getByText('Preview with my change', { exact: true }),
  ).toBeVisible();
  await button(page, 'Keep my change').click();
  await expect(source).toHaveSource(result);
  const staged = await downloadProject(page);
  expect(staged.bundle.documents).toEqual([
    { name: 'generated.sysml', text: firstText },
  ]);
  expect(staged.bundle.drafts).toEqual([
    { name: 'generated.sysml', text: result },
  ]);
  await button(page, 'Apply source').click();
  await expectPart(page, 'remoteLabel');
  await button(page, 'Undo source').click();
  await expect(source).toHaveSource(firstText);
  await expectPart(page, 'label');
  await button(page, 'Redo source').click();
  await expect(source).toHaveSource(result);
  await expectPart(page, 'remoteLabel');
  await expectPart(page, 'pointMarker');
  expect(posts).toHaveLength(2);
  await preview(page, next);
  expect(posts.at(-1)).toEqual(reviewPost(firstCommit, result));
  await confirmSave(page, secondCommit);
  expect(posts.at(-1)).toEqual(commitPost(1));
});
