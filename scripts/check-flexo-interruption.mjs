// Run after npm run build. A fresh browser profile uses its normal HTTP cache.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { chromium, expect } from '@playwright/test';
import { createFlexoServer } from './serve-flexo.mjs';

const server = await createFlexoServer({ token: 'synthetic' });
const source = `package Sample {
    part def Plot {
        attribute width = 8;
    }
}
`;
const draft = source.replace('width = 8', 'width = 12');
const browser = await chromium.launchPersistentContext('', {
  serviceWorkers: 'block',
  viewport: { width: 1440, height: 940 },
});
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const page = browser.pages()[0];
  const button = (name) => page.getByRole('button', { name, exact: true });
  page.setDefaultTimeout(45000);
  await page.goto('http://127.0.0.1:' + server.address().port + '/app');
  const [file] = await Promise.all([
    page.waitForEvent('filechooser'),
    button('Open files or project').click(),
  ]);
  await file.setFiles({
    name: 'sample.sysml',
    mimeType: 'text/plain',
    buffer: Buffer.from(source),
  });
  const plot = page.getByRole('group', { name: 'part def Plot', exact: true });
  await expect(plot).toContainText('DataValue = 8', { timeout: 60000 });
  if (await button('Show source and model').isVisible())
    await button('Show source and model').click();
  const field = page.getByRole('textbox', {
    name: 'SysML source',
    exact: true,
  });
  await field.press('ControlOrMeta+a');
  await page.keyboard.insertText(draft);
  await expect(button('Apply source')).toBeEnabled();

  const stopped = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await stopped;
  await button('Apply source').click();
  await expect(plot).toContainText('DataValue = 12', { timeout: 60000 });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    button('Download project').click(),
  ]);

  const bundle = JSON.parse(await readFile(await download.path(), 'utf8'));
  assert.equal(bundle.documents[0].text, draft);
  assert.deepEqual(bundle.drafts, bundle.documents);
  console.log(
    'Applied and downloaded the draft after stopping the local gateway.',
  );
} finally {
  await browser.close();
  if (server.listening) server.close();
}
