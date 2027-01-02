import { expect, test } from 'vitest';
import { readProjectFiles } from './projectFiles';

const root = {
  project: '11111111-1111-4111-8111-111111111111',
  commit: '22222222-2222-4222-8222-222222222222',
};
const data = {
  root,
  projects: [
    {
      ...root,
      documents: [{ name: 'src/a.sysml', text: 'package A {}' }],
      usages: [],
    },
  ],
};
const file = (content: BlobPart, name = 'entry.sysml-sources.json') =>
  new File([content], name);

test('a named offline source graph is imported explicitly, without changing ordinary project validation', async () => {
  const text = JSON.stringify(data);
  const project = await readProjectFiles([file(text)]);
  expect(project.name).toEqual('entry');
  expect(project.documents).toEqual(data.projects[0]!.documents);
  expect(project.drafts).toEqual(project.documents);
  await expect(readProjectFiles([file(text, 'other.json')])).rejects.toThrow();
  await expect(
    readProjectFiles([file(text), file('package B {}', 'b.sysml')]),
  ).rejects.toThrow();
});
test('offline sources reject damaged bytes, dangling dependencies and unknown fields without showing source text', async () => {
  for (const payload of [
    new Uint8Array([0xff, 0]),
    JSON.stringify({ ...data, unrecognized: 'sensitive' }),
    JSON.stringify({
      root,
      projects: [{ ...data.projects[0], usages: [root] }],
    }),
    'sensitive invalid JSON',
  ]) {
    await expect(readProjectFiles([file(payload)])).rejects.toThrow(
      'Cannot open this source graph.',
    );
  }
});
