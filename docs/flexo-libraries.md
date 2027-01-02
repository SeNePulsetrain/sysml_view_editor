# Pinned project libraries

A Flexo `ProjectUsage` selects a project and a commit. A SysML `import` makes names available in a namespace. A project link alone does not insert an import into the source. An import alone never triggers a network search.

For a **local copy**, start the [read-only launcher](../README.md#open-a-local-copy-from-flexo) with `FLEXO_PROJECT_USAGE=1`. Inspect the pinned library IDs in **Open from Flexo**. Opening the copy includes the root notation and one generated document for each library under `libraries/<project>/<commit>/`. The library files can be edited locally. Downloading and reopening the project preserves these files and paths. It does not reconnect them to Flexo. The separate drawing lab cannot follow these links or save this copy.

The server must return `ProjectUsage` records in the commit's JSON element pages and generate SysML text for the remaining model, preserving symbolic references such as an external package name. Older servers may reject these references or fail during text generation. The launcher accepts the UUID references `usedProject` and `usedCommit` (or `usedProjectCommit`). It checks that both commit fields agree if both appear. It never follows a library's current branch. Without the option, an ordinary checkout stops if it encounters a project link.

The gateway resolves transitive links with the same read-only credentials and a 90-second total budget. Every commit read retains its own 30-second limit. A missing, inaccessible or conflicting version, a cycle, a repeated direct reference or a source limit violation stops the checkout. The editor supports one revision per project and resolves the resulting files together. All names share one analysis context. Verify cross-project relationships separately. In particular, a server checking just the consuming project may reject an unresolved external reference even when the editor resolves the complete set.

## Named sources offline

Use **Open files or project** with one UTF-8 file ending in `.sysml-sources.json`. This input can carry several named sources for a single project. Supply all referenced snapshots inline, as in this example.

```json
{
  "root": {
    "project": "11111111-1111-4111-8111-111111111111",
    "commit": "22222222-2222-4222-8222-222222222222"
  },
  "projects": [
    {
      "project": "11111111-1111-4111-8111-111111111111",
      "commit": "22222222-2222-4222-8222-222222222222",
      "documents": [
        {
          "name": "drawing.sysml",
          "text": "package Drawing { private import Shapes::*; part spot : Mark; }"
        },
        { "name": "notes.sysml", "text": "package Notes {}" }
      ],
      "usages": [
        {
          "project": "33333333-3333-4333-8333-333333333333",
          "commit": "44444444-4444-4444-8444-444444444444"
        }
      ]
    },
    {
      "project": "33333333-3333-4333-8333-333333333333",
      "commit": "44444444-4444-4444-8444-444444444444",
      "documents": [
        { "name": "shapes.sysml", "text": "package Shapes { part def Mark; }" }
      ],
      "usages": []
    }
  ]
}
```

The input is capped at 24 MiB with a combined limit of 20 files and 5 MiB of UTF-8 source. Use distinct relative `.sysml` paths, including after Unicode normalization and conversion to lowercase. Keep the original file if you need the exact dependency graph. This is a local import format. The existing project download format remains unchanged. Offline IDs are claims supplied by the file. The editor makes no server requests to authenticate them.

## Check an upgrade before changing a project

Expand the pinned libraries in **Open from Flexo**. Choose a direct library, enter a different commit UUID and select **Compare commits**. Inspect the reference issues as well as errors. A removed type may appear as a warning. Stop a running comparison or change the selection to discard the preview. **Open local copy** always opens the original pinned versions.

A separate read-only MCP process can request the same reports. Start the enabled local gateway on its default port 4180. Give the token only to that gateway. Launch the MCP process without credentials and with exactly one project and branch UUID.

```sh
node scripts/flexo-usage-mcp.mjs PROJECT BRANCH
```

- `inspect_project_usage` takes the expected consumer commit as `base`.
- `preview_library_change` takes `base`, the direct library project UUID as `library`, its pinned commit as `from` and the candidate commit as `to`.

The two tools return IDs, counts and generated file changes. They cannot save a change or request source text. The launcher can check two different reports concurrently, each in a separate worker with a two-minute budget. Identical concurrent requests share the running check. Cancelling one client leaves the others connected. Completed reports are never cached. It rechecks the consuming branch before returning a report. A changed head invalidates the result. No library branch is consulted.

After `npm run build`, these read-only commands report revision IDs and diagnostic counts. A candidate also reports dependent projects and changed filenames. The offline command reads standard input without contacting the gateway. The others require the read-only process settings `FLEXO_TOKEN` and optionally `FLEXO_URL` and contact Flexo directly from Node.

```sh
node scripts/inspect-flexo-usage.mjs --offline < drawing.sysml-sources.json
node scripts/inspect-flexo-usage.mjs PROJECT BRANCH HEAD
node scripts/inspect-flexo-usage.mjs PROJECT BRANCH HEAD LIBRARY OLD_COMMIT CANDIDATE_COMMIT
```

Replace the uppercase arguments with UUIDs. The last command requires a direct binding to the stated old commit. It simulates changing that binding at the same consumer commit and checks both source sets with the pinned toolkit. Exit code 0 means no toolkit diagnostics, 2 means diagnostics including warnings, and 1 means the check could not complete. A clean check is limited to that snapshot and that tool. A later write needs a fresh review against the current branch.

Run `node --test scripts/inspect-flexo-usage.integration.mjs` after building to exercise the real toolkit with a simulated API. For a live test use only an isolated disposable server with a short-lived test token, explicit loopback `FLEXO_URL` and Chromium installed. `node scripts/check-flexo-libraries.mjs --create-synthetic-projects` creates two new projects, tests name resolution in the browser, checks a broken upgrade and switches the binding forward and back in separate commits. It replaces only the newly created test library and leaves both test projects on the server. Never use a full text replacement to preserve project bindings. Text omits the metadata, so a replacement can remove those links. Add `--race` to test competing upgrades on a stack that advertises conditional branch commits.
