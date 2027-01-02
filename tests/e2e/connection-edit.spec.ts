import {
  test,
  fillSource,
  startExample,
  expect,
  ready,
  importAssembly,
  observeEvaluations,
  openView,
  moveNode,
  downloadProject,
  semanticPositions,
} from './support';

test('@critical change and remove a named connection with explicit review and undo', async ({
  page,
}) => {
  test.setTimeout(220_000);
  const evaluations = await observeEvaluations(page);
  await ready(page);
  const documents = await importAssembly(page);
  await openView(page, 'devices');
  await moveNode(
    page,
    page.getByRole('group', { name: 'part primary : Device', exact: true }),
  );
  const positions = semanticPositions(
    (await downloadProject(page)).bundle,
    evaluations,
  );
  const edge = page.getByRole('group', { name: /connection handoff:/ });
  const inspector = page.getByRole('complementary', { name: 'Properties' });
  const edit = inspector.getByRole('button', {
    name: 'Edit connection',
    exact: true,
  });
  const dialog = page.getByRole('dialog');
  const action = dialog.getByRole('combobox', { name: 'Connection action' });
  const port = dialog.getByRole('combobox', { name: 'Replacement port' });
  const source = page.getByRole('textbox', { name: 'SysML source' });
  const undo = page.getByRole('button', { name: 'Undo source', exact: true });
  const redo = page.getByRole('button', { name: 'Redo source', exact: true });
  const owner = 'Assembly::Station::bay';
  const original = documents[0]!.text;
  const before = 'connection handoff connect primary.output to standby.input;';
  const after = 'connection handoff connect primary.output to standby.service;';
  const changed = original.replace(before, after);
  async function select() {
    await edge.focus();
    await edge.press('Enter');
    await page
      .getByRole('button', { name: 'Inspect selection', exact: true })
      .click();
    await edit.click();
    await expect(dialog).toHaveAccessibleName('Edit connection');
    await expect(dialog).toContainText(owner + '::handoff');
  }
  async function apply() {
    await expect(dialog).toHaveAccessibleName('Review source change');
    await dialog.getByRole('button', { name: 'Apply change' }).click();
    await expect(dialog).not.toBeVisible();
  }
  await select();
  const review = dialog.getByRole('button', { name: 'Review source' });
  await expect(review).toBeDisabled();
  await port.selectOption(owner + '::standby.service');
  await review.click();
  await expect(dialog).toHaveAccessibleName('Review source change');
  await expect(dialog).toContainText(before);
  await expect(dialog).toContainText(after);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(source).toHaveSource(original);
  await select();
  await port.selectOption(owner + '::standby.service');
  await review.click();
  await apply();
  await expect(source).toHaveSource(changed);
  await expect(edge).toHaveAccessibleName(
    /primary.output to .*standby.service/,
  );
  const saved = await downloadProject(page);
  expect(saved.bundle.documents[1]).toEqual(documents[1]);
  expect(semanticPositions(saved.bundle, evaluations)).toEqual(positions);
  await undo.click();
  await expect(source).toHaveSource(original);
  await redo.click();
  await expect(source).toHaveSource(changed);
  await select();
  await action.selectOption('remove');
  await dialog.getByRole('button', { name: 'Review removal' }).click();
  await expect(dialog).toContainText('from the model and all views');
  await apply();
  await expect(source).toHaveSource(
    original.replace('            ' + before + '\n', ''),
  );
  await expect(edge).toHaveCount(0);
  await undo.click();
  await expect(source).toHaveSource(changed);
  await expect(edge).toHaveAccessibleName(
    /primary.output to .*standby.service/,
  );
  await page.reload();
  await startExample(page);
  await page.locator('input[type=file]').setInputFiles({
    name: 'rewired.sysml-project.json',
    mimeType: 'application/json',
    buffer: saved.buffer,
  });
  await expect(source).toHaveSource(changed);
  await openView(page, 'devices');
  await expect(edge).toHaveAccessibleName(
    /primary.output to .*standby.service/,
  );
  expect(
    semanticPositions((await downloadProject(page)).bundle, evaluations),
  ).toEqual(positions);
});

test('check the other end, restore focus and protect an unapplied draft', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await ready(page);
  const documents = await importAssembly(page);
  await openView(page, 'devices');
  const edge = page.getByRole('group', { name: /connection handoff:/ });
  await edge.focus();
  await edge.press('Enter');
  await page
    .getByRole('button', { name: 'Inspect selection', exact: true })
    .click();
  const edit = page.getByRole('button', {
    name: 'Edit connection',
    exact: true,
  });
  await edit.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveAccessibleName('Edit connection');
  const action = dialog.getByRole('combobox', { name: 'Connection action' });
  const port = dialog.getByRole('combobox', { name: 'Replacement port' });
  await action.selectOption('from');
  await port.selectOption('Assembly::Station::bay::primary.service');
  await expect(
    port.getByRole('option', { name: /primary\.input/ }),
  ).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(edit).toBeFocused();
  await edit.click();
  await action.selectOption('from');
  await port.selectOption('Assembly::Station::bay::primary.service');
  await dialog.getByRole('button', { name: 'Review source' }).click();
  await dialog.getByRole('button', { name: 'Apply change' }).click();
  const source = page.getByRole('textbox', { name: 'SysML source' });
  const changed = documents[0]!.text.replace(
    'primary.output to standby.input',
    'primary.service to standby.input',
  );
  await expect(source).toHaveSource(changed);
  await expect(edge).toHaveAccessibleName(/primary.service to .*standby.input/);
  const draft = changed + '\n// Unapplied changes';
  await fillSource(source, draft);
  await expect(edit).toBeDisabled();
  await expect(source).toHaveSource(draft);
});
