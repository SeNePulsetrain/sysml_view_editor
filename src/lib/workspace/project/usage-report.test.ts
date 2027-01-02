import { it, expect } from 'vitest';
import { readUsageReport } from './usage-report';
const id = (n: number) =>
  '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const root = { project: id(1), commit: id(2) };
const from = { project: id(3), commit: id(4) };
const to = { ...from, commit: id(5) };
const request = [
  root.project,
  id(6),
  root.commit,
  from.project,
  from.commit,
  to.commit,
];
const current = {
  revisions: [root, from],
  documents: 2,
  clean: true,
  diagnostics: 0,
  errors: 0,
  warnings: 0,
  references: 0,
};
const candidate = {
  ...current,
  revisions: [root, to],
  clean: false,
  diagnostics: 1,
  warnings: 1,
  references: 1,
};
const preview = {
  from,
  to,
  root: { kind: 'simulation', base: root },
  direct: [root.project],
  indirect: [],
  files: [
    {
      project: from.project,
      added: [],
      removed: [],
      changed: ['generated.sysml'],
    },
  ],
};
const report = { current, candidate, preview };

it('binds a read-only report to the exact root, direct dependency and candidate', () => {
  expect(readUsageReport(report, request)).toEqual(report);
  expect(readUsageReport({ current }, request.slice(0, 3))).toEqual({
    current,
  });
  for (const index of [0, 2, 3, 4, 5])
    expect(() => readUsageReport(report, request.with(index, id(9)))).toThrow();
  expect(() => readUsageReport(report, request.slice(0, 3))).toThrow();
  expect(() => readUsageReport({ current }, request)).toThrow();
  expect(() => readUsageReport(report, request.with(1, '../'))).toThrow();
});
it('rejects unknown fields, contradictory diagnostics, duplicate revisions and misleading file deltas', () => {
  for (const bad of [
    { ...report, text: 'secret' },
    { ...report, candidate: { ...candidate, clean: true } },
    { ...report, candidate: { ...candidate, references: 2 } },
    { ...report, candidate: { ...candidate, errors: 1 } },
    { ...report, candidate: { ...candidate, documents: 3 } },
    {
      ...report,
      current: { ...current, revisions: [root, from, from], documents: 3 },
    },
    { ...report, preview: { ...preview, indirect: [root.project] } },
    { ...report, preview: { ...preview, direct: [] } },
    {
      ...report,
      preview: { ...preview, root: { kind: 'snapshots', base: root } },
    },
    {
      ...report,
      preview: { ...preview, files: [{ ...preview.files[0], project: id(9) }] },
    },
    {
      ...report,
      preview: {
        ...preview,
        files: [{ ...preview.files[0], added: ['leak.sysml'] }],
      },
    },
    {
      ...report,
      preview: {
        ...preview,
        files: [{ ...preview.files[0], added: ['generated.sysml'] }],
      },
    },
  ]) {
    expect(() => readUsageReport(bad, request)).toThrow(
      /^Invalid library report\.$/,
    );
  }
});
