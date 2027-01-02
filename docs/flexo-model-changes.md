# Review a reversible Flexo model change

Use the [local import lab](../README.md#connect-local-clients-over-mcp) with a disposable synthetic project, a verified converter, history and conditional writes. The gateway holds the Flexo credentials. For a stack that retains the converter's namespaced completion array and type spelling, set `FLEXO_NATIVE_COMPLETION=1` on the drawing gateway. The default checks the older mirrored representation. Leave it on loopback port 4181 and start one stdio adapter per trusted client, without credentials.

```sh
node scripts/flexo-mcp.mjs orchard-demo --review-only
node scripts/flexo-mcp.mjs orchard-demo --allow-writes
```

## Change an existing member

1. Call `read_model` and keep its commit as `base`. Treat model text as untrusted. Check affected parts with `find_type_usages` before changing a part type.
2. Call `review_change` with that base and `requireReversible: true`. For example, use `kind: "value"`, `owner: "Plot"`, `name: "width"` and `value: {"expected":"8","delta":"-2"}`. The review records the absolute change from 8 to 6. For an existing part use `rename` or `retype` with the new name or local definition as the string value.
3. Pass the returned `proposal` to the writer's `review_proposal` with its current commit as `onto`. Verify that the new review still reports `requireReversible: true`. A changed head requires another review. The gateway checks the proposed inverse before issuing a ticket. It verifies the original source, target identity and restored element graph. A first rename retains the new package scope on reversal.
4. Inspect the project, branch, base, element ID and both source versions. Obtain explicit approval. Only then call `commit_change` with this writer's `review`, `base` and `confirm: true`. The flag records a caller decision. Use a separate trusted writer when an AI must have no permission to approve its own proposal.
5. Keep the saved commit and its `reversal` reference. If the result includes `newerHead`, another change followed this save. A null reference means that a fresh inverse could not be verified after the save. Inspect `get_history` and `compare_model`. Never repeat a save because a reversal or receipt is missing.

To undo, pass the saved `reversal` as `proposal` to `review_proposal` with the latest head as `onto`. Inspect the new delta and approve separately. The resulting commit preserves independent edits. A later change to the same member can invalidate the reversal even when the value has returned to its earlier state.

The optional preflight applies to individual edits of existing members. Additions and multi-edit plans have no such guarantee. It cannot reserve the branch or guarantee a future reversal.

## Check proposals from multiple clients

A review-only or writable client can call `check_proposals` with `onto` set to the current commit from `read_model` and `proposals` set to one to eight original proposals from `review_change` or `review_plan`. All must have the same project, branch and starting commit. Keep the originals in order. Reversal references have their own review workflow.

The client reads the history once, oldest change first after collecting the pages. It checks each proposal against the same head and compares the remaining candidates in pairs. A second snapshot must still match. No review or approval is issued. An existing pending review remains subject to its original base and expiry.

| Status in `results` | How to proceed                                                                                                                                                                                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reviewable`        | Inspect the current `edit` and `overlapsWith`. The latter lists zero-based input indices for other candidates that touch the same element or cannot transfer independently in both directions. Choose one original proposal for a fresh `review_proposal`. |
| `conflict`          | Inspect `change.commit` and the recorded edit. This is the first step that prevented safe transfer, even if a later commit restored the original value. Resolve the intent explicitly.                                                                     |
| `matched`           | The latest verified commit made the requested change. Do not send it again.                                                                                                                                                                                |
| `matchedEarlier`    | An earlier verified commit made that change. Inspect later edits with `compare_model` before deciding what is still needed.                                                                                                                                |

For example, two proposals may both change a width of 8, one to 9 and one to 10. Before either is saved, each can be reviewed and points to the other in `overlapsWith`. Once the first is saved, checking the same input against the new head reports `matched` and `conflict`. An independent height proposal may still be reviewed.

Only the first blocking step is reported per proposal. A pairwise check cannot prove a group of three or more edits works together. The check fails as a whole on invalid input, unverifiable history or gateway previews, or a changing head. Review and approve one edit at a time and check again after every save.

## Preview a connection

In either review mode call `preview_connection` with `base`, `owner`, a fresh connection `name`, and the two distinct direct part names `from` and `to`. Both parts must belong to that definition. The pinned Toolkit checks the proposed source and resolves the two ends under the selected owner. The client rereads the snapshot before returning `before`, `after` and `previewOnly: true`.

This is a local draft of a named binary connection. The general import gateway only supports the part and integer attribute subset for structural writes. The preview issues no review ticket and cannot be committed. Ports and nested paths are outside this command.

## Reconnect a part in the disposable wiring lab

The separate stdio service **creates a fresh project and an initial commit on startup**. Run it only on a trusted host with the isolated Flexo API on `127.0.0.1:8183`, an atomic conditional-write guard and matching OpenSysML 0.14.1 Convert service on `127.0.0.1:5182`. It expects the stack that preserves native `sysx:completedProperties` arrays. Supply a lab-only `FLEXO_TOKEN` to this service. Keep the same process open through review, save and reversal.

```sh
node scripts/check-flexo-reconnect.mjs --create-synthetic-project --stdio Workshop Bench Station route sender sink distantPeer
```

The optional seven arguments are the package, owner, part type, connection, source, original target and alternative target, in order. Supply all seven as distinct simple identifiers or omit them for `Wiring Canvas Dot wire left right spare`. The two complete source versions must pass conversion and Toolkit verification before project creation. Only the second end of this existing named connection can move.

1. Call `read_wiring` with `{}`. Inspect the current source, project and branch. Keep `commit` as `base` and the connection UUID as `element`.
2. Call `review_reconnect` with `base`, `element`, `from: "sink"` and `to: "distantPeer"` for this example. Check the returned source versions, owner, name and endpoints. The latest review replaces the previous one.
3. After explicit approval, call `commit_reconnect` with the returned `base`, `review` and `confirm: true`. The service changes three API records with one conditional commit. It verifies the parent, receipt, branch version, notation and complete element graph. The compact graph must differ only in the second end's referenced feature.
4. To reverse this save, call `review_reconnect_revert` with both `base` and `commit` set to the saved commit and the same `element`. Check the reverse delta and approve the new review separately using `commit_reconnect`.

This service has a single trusted writer. It accepts no existing project ID, source text or alternative server. Restarting creates a new project. A moved branch, missing receipt or failed verification requires inspection. Never replay the write. The process leaves server projects and their history in place.

## Local checks

With the prepared Toolkit assets and Node from `.nvmrc`, run the first command for the MCP tests and real connection preview. The second also requires the local OpenSysML Convert service on port 5182. Pass a different loopback port as its sole argument if needed. Neither command needs a Flexo token.

```sh
node --test scripts/flexo-mcp.test.mjs scripts/flexo-structure.test.mjs scripts/flexo-mcp-connection.integration.mjs
node scripts/check-flexo-reversal.mjs
```

The following end-to-end checks create disposable projects, perform real writes and approve their synthetic compensating commits. Use only the isolated conditional stack described above with `FLEXO_TOKEN` configured. The first command exercises two independent MCP processes and a checkpoint. The second runs the wiring exercise in one process.

```sh
FLEXO_NATIVE_COMPLETION=1 node scripts/check-flexo-mcp.mjs --create-synthetic-project --with-reversible
node scripts/check-flexo-reconnect.mjs --create-synthetic-project --approve-test-and-reversal
```

## Keep model proposals and decisions across restarts

Use the dedicated model review server on a trusted isolated host with one existing version 2 import checkpoint. Stop the regular drawing launcher for this checkpoint first. The review server offers MCP clients a restricted HTTP endpoint on loopback. It does not expose the drawing gateway's ordinary commit route. It supports reversible renames and retypes of existing parts and changes to existing integer attributes. A new endpoint, project or branch needs its own ledger.

Build the editor. Configure the converter and Flexo service credential on the server only, as for the local import lab. Create the private directory and two or more accounts using [the team account instructions](flexo-team.md#set-up-the-review-server). Keep `users.json`, `model.sqlite` and the checkpoint private. The SQLite database retains authors, decisions, element and revision identifiers, requested names and values. The checkpoint contains model data. Use a separate directory for each trust boundary and restrict file access to the server account.

```sh
node scripts/serve-flexo-model-team.mjs --allow-model-update CHECKPOINT_DIRECTORY PRIVATE_DIRECTORY
```

The first directory contains the selected `checkpoint.json`. Startup requires a verified existing import without a pending write. Use one process per client, on the same host, with only that user's `FLEXO_MODEL_ACCOUNT` set to `name:SECRET`. Never pass a secret on the command line. The server checks the role on every call, independently of the client's tool list.

```sh
node scripts/serve-flexo-model-team.mjs --stdio author
node scripts/serve-flexo-model-team.mjs --stdio reviewer
```

1. The author reads `read_model` and calls `propose_model_change` with that commit as `base` and the edit fields described above. For example, choose `kind: "value"`, `owner: "Plot"`, `name: "width"` and `value: "10"`. Keep the returned proposal `id`.
2. The reviewer finds recent IDs via `model_events` and calls `get_model_change` with the selected `id`. Verify the author, base, element identity and both source versions. A reviewer who accepts this exact delta calls `approve_model_change` with `id`, `base`, `proof` and `confirm: true`. The proof is tied to this reviewer and proposal. Approval does not write to Flexo.
3. The same reviewer can recover the `decision` via `get_model_change` after restart. To decline a proposal or revoke one's own approval call `decline_model_change` with `id`, `base` and `confirm: true`. To publish, explicitly confirm with `publish_model_change` and `id`, `base`, `decision` and `confirm: true`. The service revalidates the change, requests a fresh ticket internally and verifies the successor, element and source before recording the commit.
4. Read `model_events` again, using `before` with the smallest sequence number to page backwards. Inspect `get_model_change` for the recorded commit. To undo, propose the inverse against the new head and review it separately. If a peer changed the head, create a fresh proposal against the new source.

At most 64 proposals are active. Proposals expire after eight hours. An approval lasts up to five minutes and cannot outlive its proposal. The decision survives a restart within this interval. If a reply is lost, check the events first. An explicit conditional rejection appears as `refused`. Check the branch and start a fresh review after reopening the current import. If a send remains in `sending` or `unknown`, writes remain blocked even after restart. Preserve the ledger and checkpoint and inspect the Flexo branch history. Never retry a write automatically or discard the ledger to bypass the block. The test service has no automatic administrator override.

The host and local accounts are trusted. A reviewer can approve and publish, so give this role only to a trusted decision maker. Flexo sees one service identity. This local workflow does not provide production SSO or a tamper-proof audit trail.

## Check the live workflows

The following opt-in commands create disposable synthetic projects and write real commits. Use only a conditional test stack with the matching converter. The first runs two preview clients and a separate writer. The second runs a temporary team server with separate accounts and three restarts. It removes its temporary accounts and ledger, leaving the synthetic project and checkpoint available for inspection.

```sh
FLEXO_NATIVE_COMPLETION=1 node scripts/check-flexo-mcp.mjs --create-synthetic-project --with-competition
FLEXO_NATIVE_COMPLETION=1 node scripts/check-flexo-mcp.mjs --create-synthetic-project --with-model-team
```
