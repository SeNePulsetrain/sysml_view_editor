// Run explicitly after engines:prepare. These exercises use the editor's
// local OpenSysML binary, without a network or Flexo server.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  libraryImpact,
  libraryImpactDetails,
} from './flexo-library-impact.mjs';

const id = (n) => 'aaaa0000-0000-4000-8000-' + String(n).padStart(12, '0');
const root = { project: id(1), commit: id(2) };
const drawing = `package Canvas {
  private import StandardViewDefinitions::*;
  view diagram : GeneralView { expose Shapes::Mark; }
  view structural : InterconnectionView { expose Shapes::Mark; }
}`;
const shapes = 'package Shapes { part def Mark { attribute width = 8; } }';

function graph(version, library, source = drawing) {
  const pin = { project: id(3), commit: id(version) };
  const documents = (text) => [{ name: 'generated.sysml', text }];
  return {
    root,
    projects: [
      { ...root, documents: documents(source), usages: [pin] },
      { ...pin, documents: documents(library), usages: [] },
    ],
  };
}

const original = graph(4, shapes);
test('a different pin and moved source positions alone have no view impact', async () => {
  const summary = await libraryImpact(original, graph(5, '// note\n' + shapes));
  assert.deepEqual(summary, {
    current: { views: 2, unavailable: 0 },
    candidate: { views: 2, unavailable: 0 },
    added: 0,
    removed: 0,
    changed: 0,
    lost: 0,
    recovered: 0,
    unchanged: 2,
    unverified: 0,
  });
});

test('the local report identifies changed projected attribute values in two view kinds', async () => {
  const { summary, views, types, usages } = await libraryImpactDetails(
    original,
    graph(5, shapes.replace('8', '9')),
  );
  assert.equal(summary.changed, 2);
  assert.deepEqual(types, [{ name: 'Shapes::Mark', status: 'changed' }]);
  assert.deepEqual(usages, []);
  assert.deepEqual(views, [
    { view: 'Canvas::diagram', status: 'changed' },
    { view: 'Canvas::structural', status: 'changed' },
  ]);
});

test('an unresolved exposure invalidates the views without leaking diagnostics', async () => {
  const summary = await libraryImpact(
    original,
    graph(5, 'package Shapes { part def Ring; }'),
  );
  assert.equal(summary.lost, 2);
  assert.equal(summary.candidate.unavailable, 2);
  assert.doesNotMatch(JSON.stringify(summary), /Shapes|Canvas|Mark|Ring|sysml/);
});

test('inventory includes declared library views, excludes view definitions and comments', async () => {
  const library = (name) =>
    shapes +
    `
    package Extra {
      private import StandardViewDefinitions::*;
      // view skipped;
      view def Custom;
      view ${name} : GeneralView { expose Shapes::Mark; }
    }`;
  const { summary, views } = await libraryImpactDetails(
    graph(4, library('overviewAlpha')),
    graph(5, library('overviewBeta')),
  );
  assert.equal(summary.current.views, 3);
  assert.equal(summary.candidate.views, 3);
  assert.equal(summary.unchanged, 2);
  assert.deepEqual(views.slice(2), [
    { view: 'Extra::overviewAlpha', status: 'removed' },
    { view: 'Extra::overviewBeta', status: 'added' },
  ]);
});

test('resolve imported part typings, containment and specialization without inferring usages from imports', async () => {
  const rootSource = `package Drawing {
    private import Shapes::Mark;
    private import Shapes::Swatch;
    part def Sheet { part dot : Mark; }
    part paper : Sheet;
    part def Point :> Mark;
    part point : Point;
    part spot : Shapes::Mark;
    part other : Other::Mark;
  } package Other { part def Mark; }`;
  const library = (width) => `package Shapes {
    part def Mark { attribute width = ${width}; }
    part def Swatch { attribute width = ${width}; }
    part sample : Mark;
  }`;
  const before = graph(4, library(8), rootSource);
  const after = graph(5, library(9), rootSource);
  const result = await libraryImpactDetails(before, after);
  assert.deepEqual(result.views, []);
  assert.deepEqual(result.types, [
    { name: 'Drawing::Point', status: 'affected' },
    { name: 'Drawing::Sheet', status: 'affected' },
    { name: 'Shapes::Mark', status: 'changed' },
    { name: 'Shapes::Swatch', status: 'changed' },
  ]);
  assert.deepEqual(result.usages, [
    { name: 'Drawing::Sheet::dot', status: 'affected' },
    { name: 'Drawing::paper', status: 'affected' },
    { name: 'Drawing::point', status: 'affected' },
    { name: 'Drawing::spot', status: 'affected' },
    { name: 'Shapes::sample', status: 'affected' },
  ]);
  assert.doesNotMatch(
    JSON.stringify(result),
    /width|attribute|generated|Other|\.sysml/,
  );
});

test('compare library members, part multiplicities and usages resolved by wildcard import', async () => {
  const source =
    'package Drawing { private import Shapes::*; part sheet : Sheet; }';
  const library = (type, usage, count) => `package Shapes {
    part def Sheet { part dot : Mark[${count}]; }
    part def Mark;
    part def ${type};
    part ${usage} : ${type};
  }`;
  const { types, usages } = await libraryImpactDetails(
    graph(4, library('Circle', 'circle', 1), source),
    graph(5, library('Square', 'square', 2), source),
  );
  assert.deepEqual(types, [
    { name: 'Shapes::Circle', status: 'removed' },
    { name: 'Shapes::Sheet', status: 'affected' },
    { name: 'Shapes::Square', status: 'added' },
  ]);
  assert.deepEqual(usages, [
    { name: 'Drawing::sheet', status: 'affected' },
    { name: 'Shapes::Sheet::dot', status: 'changed' },
    { name: 'Shapes::circle', status: 'removed' },
    { name: 'Shapes::square', status: 'added' },
  ]);
});

test('resolved target changes affect the usage even when the short type name is unchanged', async () => {
  const library = (imported) => `package Left { part def Mark; }
    package Right { part def Mark; }
    package Drawing {
      private import ${imported}::Mark;
      part def Sheet { part dot : Mark; }
    }`;
  const source = 'package Model { part page : Drawing::Sheet; }';
  const { types, usages } = await libraryImpactDetails(
    graph(4, library('Left'), source),
    graph(5, library('Right'), source),
  );
  assert.deepEqual(types, [{ name: 'Drawing::Sheet', status: 'affected' }]);
  assert.deepEqual(usages, [
    { name: 'Drawing::Sheet::dot', status: 'affected' },
    { name: 'Model::page', status: 'affected' },
  ]);
});

test('zero views is distinct from a failed parse or truncated inventory', async () => {
  const plain = 'package Canvas { part spot : Shapes::Mark; }';
  const base = graph(4, shapes, plain);
  const empty = await libraryImpact(base, graph(5, shapes, plain));
  assert.deepEqual(empty.current, { views: 0, unavailable: 0 });
  assert.deepEqual(empty.candidate, empty.current);
  const failure = /^Error: Cannot verify the complete view inventory\.$/;
  await assert.rejects(
    libraryImpact(base, graph(5, 'package Shapes { bad parser }', plain)),
    failure,
  );
  const many = Array.from({ length: 33 }, (_, i) => 'view v' + i + ';').join(
    ' ',
  );
  await assert.rejects(
    libraryImpact(
      base,
      graph(5, shapes + ' package Extra { ' + many + ' }', plain),
    ),
    failure,
  );
});
