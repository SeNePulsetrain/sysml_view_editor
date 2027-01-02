# Review a library update with separate accounts

This optional launcher builds on [the direct library update workflow](flexo-libraries.md#review-and-change-a-direct-binding-on-a-disposable-branch). The standard launchers retain their existing permissions. Use a disposable project on an isolated test stack with atomic conditional writes. The gateway owns one Flexo service credential and restricts updates to one configured project and branch. Only an existing canonical library pin can change.

## Set up the review server

Use the pinned Node version, install the locked dependencies and run `npm run build`. Create a private directory outside the web build, repository and any shared folders. On Unix make the directory accessible only to its owner (0700). On Windows restrict the directory ACL to the gateway account. Never place the directory in a backup or synchronizer accessible to clients.

Run the following command separately for each account in a private terminal. Its output includes a new high-entropy secret and the corresponding SHA-256 digest. Give the secret only to the account owner. Keep it out of command arguments, logs, source control, tool arguments and model prompts.

```sh
node scripts/serve-flexo-team.mjs --new-key
```

Create `users.json` in the private directory. Replace the two placeholders with the distinct lowercase hex digests from the commands.

```json
[
  { "name": "alice", "role": "author", "digest": "AUTHOR_DIGEST" },
  { "name": "bob", "role": "reviewer", "digest": "REVIEWER_DIGEST" }
]
```

Use an individual, stable name for each person or agent. Never reassign names. Accounts have one role each. Use distinct accounts managed by separate people or processes for proposing and reviewing. The gateway reads the file at startup. Stop it to revoke or rotate a key, update the file and restart it. Use a fresh private browser session after account changes.

With the short-lived Flexo service token in `FLEXO_TOKEN` and the loopback API root with explicit port in `FLEXO_URL`, start the gateway.

```sh
node scripts/serve-flexo-team.mjs --allow-team-update PROJECT BRANCH PRIVATE_DIRECTORY
```

The launcher listens on 127.0.0.1 port 4182. It creates `reviews.sqlite` in the private directory. Keep that file and its SQLite sidecars private. The ledger belongs to the exact API origin, project and branch. Never reuse that origin and ledger for a different backing repository.

## Propose and approve

1. Start [the proposal MCP adapter](flexo-libraries.md#propose-a-version-change-from-more-than-one-client) with only the author's `FLEXO_PROPOSAL_ACCOUNT` in the form `alice:SECRET`. It can read the pinned revision IDs, propose and recheck its own suggestion. It has no Flexo service token. A rebase is limited to the original author. Identical proposals share the first live proposal ID and attribution.
2. As a reviewer, open `http://127.0.0.1:4182/app` and enter the reviewer name and secret at the browser prompt. Select **Open from Flexo**, choose the configured branch and load the proposals. Verify the author and proposal ID, compare the candidate and review the named effects. A manual comparison alone cannot authorize an update. A matching unexpired proposal is required.
3. **Confirm library update** consumes the review and rechecks the proposal against the active branch, tag, library usage, model and views. A successful confirmation records the new commit. Another reviewer cannot use the ticket. An explicit cancellation revokes the ticket. The server records approval independently from the final write result.
4. To reverse the change, an author proposes the earlier pin against the new head. A reviewer confirms it as a new commit. Old approvals cannot authorize a different change.

## Inspect the history and recover

In the pinned libraries section, open **Review history** to see the latest 25 events on the configured branch. Expand an entry to check the proposal, revisions and resulting commit. Use **Earlier events** for the previous page. Viewing events does not request or confirm a change.

Reviewers can read `GET /flexo-api/library/audit` on this launcher with the reviewer HTTP Basic credentials and the `X-Flexo-Client: editor` header. The endpoint returns up to 100 events in sequence order. For subsequent pages pass `?after=SEQ` using the last sequence number. The event records a timestamp in milliseconds, actor, action, proposal ID, selected revisions and related ID. For a rebase, the related ID names the prior proposal. For a saved update it names the verified Flexo commit.

The store contains revision references, actor names, impact counts, timestamps, state and review fingerprints. A send also records the branch validator and a unique save marker. No model sources, access secrets, raw tickets or named model deltas are recorded. Proposals remain eligible for up to eight hours, tickets and receipts for five minutes. The proposal list is bounded to 16 per head and 64 active entries. A browser reload loses the locally held ticket. Start a fresh review after reloading. The database retains the history beyond ticket expiry.

After an interrupted send, startup checks the recorded parent and the current branch using read operations only. The gateway accepts a result only when the immediate successor carries the exact save marker, a changed validator, unchanged notation and the complete expected element set with just the approved pin replaced. It never repeats the write. A subsequent unrelated commit can make this test fail. If the result cannot be verified, new writes remain blocked across restarts. Stop the launcher, preserve the database and check Flexo history and element data against the last approved change. A missing success event alone cannot establish that the write failed. Do not retry a write or delete the ledger to clear a block. This test launcher has no automatic administrator override.

HTTP Basic on loopback is intended for a trusted isolated test host. The server operator and any process with access to the private files remain trusted. The ledger is local to this gateway and can be altered by its administrator. This limits the assurance the audit history provides. A shared network deployment still needs authenticated encrypted transport, individual upstream identities or delegated rights, managed secrets, retention, backups and recovery procedures.

## Verify

`node --test scripts/flexo-team.test.mjs` exercises roles, competing connections, persisted reviews, expiry, cancellation and uncertain outcomes. After building, `node --test scripts/flexo-team.integration.mjs` runs the real browser and engines against a simulated HTTP API. On a disposable conditional stack, `node scripts/check-flexo-libraries.mjs --create-synthetic-projects --team` uses real Flexo projects and temporary accounts. During the conditional POST, it snapshots the durable ledger before processing the reply. A separate launcher starts from this snapshot and must recover the same verified commit. The test counts the consumer commit requests to catch unintended resends. It leaves the two generated projects on the server and removes its temporary account directory after the run.
