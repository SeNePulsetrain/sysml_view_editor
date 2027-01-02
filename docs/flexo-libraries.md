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
- `locate_library_element` takes `base` and an exact `element` UUID. It checks every project in the pinned checkout and returns `checked` and `paths`. Each path starts at the consuming revision and ends at a revision whose element pages contain that UUID. A root hit has one entry. When two chains reach the same revision the report keeps one shortest chain, breaking ties by project UUID. Empty paths mean no match. Multiple paths mean several projects returned the same UUID. A match alone does not establish semantic ownership or resolve a type name.
- `resolve_library_type` takes `base` and the `element` UUID of a root `PartUsage`. On success, `typing.element` is the Flexo UUID of the external `PartDefinition` and `typing.path` leads to its pinned project and commit.

Type resolution checks the combined source in the toolkit and requires one explicit typing, no diagnostics and an unambiguous match between the source units and both projects' JSON records. It rejects conflicting IDs or qualified names, missing records, local targets and standard library targets. The lookup is limited to 50,000 rows and 5 MiB of indexed part names across the checkout. The result describes the combined toolkit session. It does not assert server-side visibility or publish a binding.

The read tools return IDs, counts and generated file changes. They cannot save a change or request source text. The launcher can check two different reports concurrently, each in a separate worker with a two-minute budget. Identical concurrent requests share the running check. Cancelling one client leaves the others connected. During a single comparison each unchanged project and commit pair is read once. Completed reports are never cached. Every new check revalidates access to the pinned revisions. It rechecks the consuming branch before returning a report. A changed head invalidates the result. No library branch is consulted.

After `npm run build`, these read-only commands report revision IDs and diagnostic counts. A candidate also reports dependent projects and changed filenames. The offline command reads standard input without contacting the gateway. The others require the read-only process settings `FLEXO_TOKEN` and optionally `FLEXO_URL` and contact Flexo directly from Node.

```sh
node scripts/inspect-flexo-usage.mjs --offline < drawing.sysml-sources.json
node scripts/inspect-flexo-usage.mjs PROJECT BRANCH HEAD
node scripts/inspect-flexo-usage.mjs PROJECT BRANCH HEAD LIBRARY OLD_COMMIT CANDIDATE_COMMIT
```

Replace the uppercase arguments with UUIDs. The last command requires a direct binding to the stated old commit. It simulates changing that binding at the same consumer commit and checks both source sets with the pinned toolkit. Exit code 0 means no toolkit diagnostics, 2 means diagnostics including warnings, and 1 means the check could not complete. A clean check is limited to that snapshot and that tool. A later write needs a fresh review against the current branch.

Run `node --test scripts/inspect-flexo-usage.integration.mjs` after building to exercise the real toolkit with a simulated API. For a live test use only an isolated disposable server with a short-lived test token, explicit loopback `FLEXO_URL` and Chromium installed. `node scripts/check-flexo-libraries.mjs --create-synthetic-projects` creates two new projects, tests name resolution in the browser, checks a broken upgrade and switches the binding forward and back in separate commits. It replaces only the newly created test library and leaves both test projects on the server. Never use a full text replacement to preserve project bindings. Text omits the metadata, so a replacement can remove those links. Add `--race` to test competing upgrades on a stack that advertises conditional branch commits.

## Review and change a direct binding on a disposable branch

The standard launcher and the library MCP tools remain read-only. To evaluate one real update, first deploy the conditional Flexo API with atomic Layer 1 writes in an isolated test environment. Verify that concurrent requests with the same branch tag produce a single successor. The API must advertise `Flexo-Branch-Precondition: if-match` and return a strong branch ETag. The header alone cannot establish that the backing service enforces the condition. Never use this mode against an unverified stack.

After a build, supply a short-lived `FLEXO_TOKEN` to the process and set `FLEXO_URL` to the loopback API root with an explicit port. Start the dedicated launcher with lowercase UUIDs for one consuming project and branch.

```sh
node scripts/serve-flexo-library.mjs --allow-library-update PROJECT BRANCH
```

Open `http://127.0.0.1:4182/app` on a trusted single-user machine. Set `FLEXO_PORT` to change this port. Keep the token out of the browser and stop the process after use. This is a local tool. Other local processes with access to the gateway could also request and confirm a review.

1. Select **Open from Flexo**, choose the configured project and branch, expand the pinned libraries and enter a different commit for a direct library.
2. Select **Compare commits**. If both analyses are clean, select **Review library update**. Check the consumer, library and old and new revisions. No commit has been sent yet.
3. **Confirm library update** creates a real commit. The gateway rechecks the proposal, then sends one incremental JSON change under the reviewed branch tag. It verifies the new branch head, predecessor and unique receipt marker, unchanged notation and the complete element set. Save the new commit ID and select **Reload branch**.
4. To reverse the update, compare the previous library commit against the refreshed branch, review and confirm again. This appends another commit and retains the intervening history.

Only an existing, unambiguous `ProjectUsage` in the canonical `usedProject` and `usedCommit` form is writable. Additional attributes, changes in other library revisions and diagnostics on either side prevent the update. The gateway must receive confirmation within five minutes of issuing a ticket for that exact selection. An accepted confirmation may finish checking and writing later. **Cancel review** revokes a received ticket on the gateway. Closing the dialog, losing the cancellation response or changing the selection only guarantees local dismissal. Unused tickets expire. Confirming consumes all pending approvals on this branch. Reload and review after a conflict. If recovery cannot verify a lost reply, check the Flexo history before any further action. The gateway stops issuing approvals when it cannot verify a sent commit. It never automatically repeats a write.

A clean toolkit analysis checks the assembled snapshots locally. It cannot establish full cross-project validation at the server. Keep the original JSON. A full text replacement loses binding metadata on older servers. The companion API change rejects that replacement on a bound branch.

Run `node scripts/check-flexo-libraries.mjs --create-synthetic-projects --race --review-update` only on a disposable conditional stack. It creates new test projects and checks a rejected candidate, ticket revocation, explicit browser confirmation, replay rejection and one compensating commit from competing confirmations.

## Propose a version change from more than one client

Use the [dedicated launcher](#review-and-change-a-direct-binding-on-a-disposable-branch) above on port 4182. Start a separate stdio adapter for each trusted client on the same host. Pass the same project and branch UUIDs to all adapters. Only the launcher needs a Flexo token. Start the adapters without credentials.

```sh
node scripts/flexo-proposal-mcp.mjs PROJECT BRANCH
```

- Call `library_state` with an empty object to read the current `base` and every direct library and pinned commit. Poll again before proposing a change or after someone else commits.
- Call `propose_library_change` with `base`, `library`, `from` and `to` (all lowercase UUIDs). The candidate must already exist. Keep the returned proposal ID with these four values. An identical request on the same head returns the same live ID. The report lists direct and indirect dependents **within this checkout**, file differences, diagnostics and view counts. It does not scan the server for other consumers.
- If the branch advances, call `rebase_library_proposal` with the original `id`, old base as `previous`, new `base` and unchanged `library`, `from` and `to`. The gateway checks up to eight predecessor links. It rejects a replaced or changed binding even when a later commit restored the old pin. A successful transfer checks the new model again and supplies a proposal for that head. No approval transfers.
- In the browser select **Load proposals** under the pinned libraries, choose a proposal and select **Use proposal**. This fills the candidate and clears any previous comparison. Compare, review and explicitly confirm as above. Reload the branch after saving. To undo, propose the old commit against the new head and review that change separately.

The proposal adapter has no confirm tool. The gateway holds up to 16 proposals per head and 64 in total, in memory for at most eight hours. Older heads can be evicted sooner. Restarting this single-user launcher clears proposals, reviews and receipts. For distinct accounts and a persistent review history use [team review](flexo-team.md). Other clients see only proposals for the current head. Local processes able to call the HTTP API directly share the launcher's authority. Isolate that API from untrusted clients.

### What the review checks

The browser review shows names of added, removed or changed named part definitions and part usages. It also marks affected declarations where the engine resolves dependencies such as typing or specialization. An import alone creates no part usage. This is a structural comparison with limited type coverage. It cannot prove behavioral equivalence. Names stay in the local browser review. The proposal adapter receives the file report and aggregate view counts.

The gateway evaluates named explicit views in both graphs with OpenSysML. It compares selected subjects and projected nodes, edges and values. It cannot assess pixel layout or external diagrams. An unavailable, removed or unverifiable view prevents confirmation. A renamed view counts as removal and addition. Each side is limited to 32 views and 2,000 declarations. Review and confirmation must agree on the same details.

### Lost replies

If the Flexo connection breaks during the write, the launcher reads the branch again. It accepts only the exact successor with the unique save marker, expected parent, changed branch tag, unchanged notation and expected elements. A concurrent later commit can leave this result uncertain. If the browser loses the confirmation reply it can request the receipt once using the same ticket. The launcher retains the last 16 verified receipts for up to five minutes. Neither check resends a commit. If the outcome stays unknown, stop and inspect the branch history before restarting the gateway.

On a disposable conditional stack, `node scripts/check-flexo-libraries.mjs --create-synthetic-projects --race --proposals` exercises two stdio clients, an independent edit, competing proposals, browser approval and a compensating commit with a dropped confirmation reply. It creates synthetic projects and leaves them on the test server.

## Check a library across selected project branches

Before proposing a change, identify other consumers of the exact revision. Set `FLEXO_URL` and `FLEXO_TOKEN` for the local reader and pass one to eight distinct consumer project and branch pairs.

```sh
node scripts/inspect-flexo-consumers.mjs LIBRARY FROM PROJECT_A BRANCH_A PROJECT_B BRANCH_B
```

All arguments are lowercase UUIDs. The command reads the selected checkouts and their pinned dependencies. It never searches for additional projects. Each JSON row records the head inspected and the library commit found, or null if absent. A direct reference takes priority over an indirect path to the same revision. A different pin is reported as `other-version`. A project without a reference is `unused`, even if an import has the same name as a package in the library.

The command rechecks every head at the end. Any detected movement, access error or invalid graph fails the whole report. Each row describes a specific commit. There is no atomic read across branches. Recheck before acting. Updating a direct consumer does not move a downstream project pinned to an earlier revision of that consumer.

To verify these cases on a disposable conditional stack, run `node scripts/check-flexo-libraries.mjs --create-synthetic-projects --consumers`. This creates a library and four synthetic projects and leaves them on the server.
