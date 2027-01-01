import {
  test,
  expect,
  waitForLauncher,
  activeWorkspaceTab,
  treeLabelCollisions,
  overviewNodeText,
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

test('long overview names stay legible within their own nodes', async ({
  page,
}) => {
  const long =
    'aReallyLongIdentifierDescribingAnIndividuallyNamedTreeInThePark';
  const names = [long + 'A', long + 'B'];
  await page.goto('/app');
  await waitForLauncher(page);
  await page.locator('input[type=file]').setInputFiles([
    {
      name: 'model.sysml',
      mimeType: 'text/plain',
      buffer: Buffer.from(`package Orchard {
    part def Plot {
        part ${names[0]} : Orchard::Tree;
        part ${names[1]} : Orchard::Tree;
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
  for (const name of names) {
    const text = name + ' : Orchard::Tree';
    await expect
      .poll(() => overviewNodeText(page, text), { timeout: 10000 })
      .toEqual({ text, bounded: true, fits: true });
  }
});
