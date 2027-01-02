// Real browser, MCP, gateway, SQLite, toolkit and OpenSysML. Only the
// upstream conditional API uses a synthetic loopback fixture in this test.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { checkTeam } from './check-flexo-team.mjs';

test(
  'restart between proposal, approval and audit with distinct authenticated roles',
  { timeout: 180000 },
  async (t) => {
    const [
      project,
      branch,
      base,
      library,
      from,
      to,
      usage,
      commit,
      root,
      shape,
    ] = Array.from({ length: 10 }, () => randomUUID());
    const ref = (id) => ({ '@id': id });
    const token = randomUUID();
    let head = base,
      description;
    let writes = 0,
      unexpected = 0;
    function expectedChange({ change }) {
      return (
        change.length === 1 &&
        change[0].identity['@id'] === usage &&
        change[0].payload.usedCommit['@id'] === to
      );
    }
    const server = createServer(async (req, res) => {
      const link = '/projects/' + project;
      const json = (data) =>
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify(data));
      if (req.headers.authorization !== 'Bearer ' + token) {
        unexpected++;
        return res.writeHead(403).end();
      }
      const meta = (owner, id) => ({
        ...ref(id),
        '@type': 'Commit',
        owningProject: ref(owner),
        ...(id === commit ? { previousCommit: ref(base), description } : {}),
      });
      if (
        req.method === 'POST' &&
        req.url === link + '/commits?branchId=' + branch
      ) {
        writes++;
        if (head !== base || req.headers['if-match'] !== '"tag-1"')
          return res.writeHead(412).end();
        let body = '';
        for await (const chunk of req) body += chunk;
        const saved = JSON.parse(body);
        if (!expectedChange(saved)) return res.writeHead(400).end();
        description = saved.description;
        head = commit;
        return json(meta(project, commit));
      }
      if (req.method === 'GET') {
        if (req.url === link + '/branches/' + branch) {
          res.setHeader('ETag', head === base ? '"tag-1"' : '"tag-2"');
          res.setHeader('Flexo-Branch-Precondition', 'if-match');
          return json({
            ...ref(branch),
            '@type': 'Branch',
            head: ref(head),
            owningProject: ref(project),
          });
        }
        for (const [owner, id] of [
          [project, base],
          [project, commit],
          [library, from],
          [library, to],
        ]) {
          const path = '/projects/' + owner + '/commits/' + id;
          if (req.url === path) return json(meta(owner, id));
          if (req.url.split('?')[0] === path + '/elements') {
            const consumer = owner === project;
            if (req.headers.accept === 'text/plain') {
              const text = consumer
                ? 'package Drawing { private import Shapes::*; part spot : Mark; }'
                : id === from
                  ? 'package Shapes { part def Mark; }'
                  : 'package Shapes { part def Mark; part def Triangle; }';
              return res
                .writeHead(200, { 'Content-Type': 'text/plain' })
                .end(text);
            }
            const elements = [
              { ...ref(consumer ? root : shape), '@type': 'Package' },
            ];
            if (consumer)
              elements.push({
                ...ref(usage),
                '@type': 'ProjectUsage',
                usedProject: ref(library),
                usedCommit: ref(id === base ? from : to),
              });
            return json(elements);
          }
        }
      }
      unexpected++;
      res.writeHead(404).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const config = {
      endpoint: 'http://127.0.0.1:' + server.address().port,
      token,
    };
    await checkTeam(
      config,
      {
        project,
        branch,
        guard: async (expected) => assert.equal(head, expected),
      },
      { project: library, commit: async () => to },
      { base, from, usage },
    );
    assert.equal(writes, 1);
    assert.equal(unexpected, 0);
    assert.equal(head, commit);
  },
);
