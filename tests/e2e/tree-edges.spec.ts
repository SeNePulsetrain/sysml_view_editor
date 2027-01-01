import {
  test,
  expect,
  waitForLauncher,
  activeWorkspaceTab,
  treeLabelCollisions,
} from './support';

test('named overview keeps each branch label clear of sibling lines', async ({
  page,
}) => {
  await page.goto('/app');
  await waitForLauncher(page);
  await page.locator('input[type=file]').setInputFiles([
    {
      name: 'model.sysml',
      mimeType: 'text/plain',
      buffer: Buffer.from(`package Orchard {
    part def Plot {
        part apple : Orchard::Tree;
        part plum : Orchard::Tree;
        attribute width = 8;
    }
    part def Tree;
}
`),
    },
    {
      name: 'views.sysml',
      mimeType: 'text/plain',
      buffer: Buffer.from(`package Garden {
    private import StandardViewDefinitions::*;
    view overview : GeneralView { expose Orchard::Plot; }
}
`),
    },
  ]);
  await expect(activeWorkspaceTab(page)).toHaveAttribute(
    'title',
    'view:Garden::overview',
  );
  await page.getByRole('button', { name: 'Fit view', exact: true }).click();
  await expect
    .poll(() => treeLabelCollisions(page), { timeout: 10000 })
    .toEqual({ labels: ['apple', 'plum', 'width'], hits: [] });
});
