# Changelog

This log starts with the December 15, 2026 deployment. It tracks changes on `develop` and verified deployments to the [hosted sandbox](https://openmbee-view-editor.vercel.app/app).

## Pending deployment

<!-- Add new entries here. Move only the changes included in a verified deployment. -->

- Locate element UUIDs across pinned libraries and inspect a shortest dependency path for every matching revision. Resolve an imported part type to its verified declaration UUID and pinned library.
- Change either port or remove a named connection in a local interconnection diagram. Review the exact SysML edit before applying it and use **Undo source** to restore the previous connection.
- Fit larger overview previews and separate labels for repeated type usages while keeping fixed symbols in place.
- Persist proposals and approvals for reversible model edits on a dedicated local test server. Check competing proposals with three MCP clients.
- Check up to eight model proposals against one verified history and identify competing edits before requesting approval.
- Separate proposal and review accounts on an optional local team gateway. Keep the decision history and verified receipts across restarts.
- Check the reverse operation before approving a part or integer attribute edit. Preview a connection between two local parts with the toolkit. In the [isolated wiring lab](docs/flexo-model-changes.md#reconnect-a-part-in-the-disposable-wiring-lab), review and reverse an endpoint change on a new test project.
- Improve measured overview layout issues while preserving positions outside the allowed selection.
- Identify direct and indirect users of an exact library revision across explicitly selected Flexo branches.
- Propose and recheck a pinned library change from separate local MCP clients. Review affected parts and views in the browser and recover verified receipts after a dropped reply without resending the commit.
- Revoke a library review when the user explicitly cancels it. Keep the candidate and original documents independent during comparison.
- Read unchanged library snapshots once per comparison and recheck permissions on the next request.
- Review a direct library update on an explicitly enabled test branch, commit the binding conditionally and verify the result before reloading.
- Open pinned project libraries in the read-only Flexo launcher or import a named offline source graph. Check a simulated version change against the complete source set.
- Group MCP history by declaration, check intervening identities before transferring edits, locate uses of a local part type and preview independent edits together. Accept an integer adjustment only when the expected current value matches.
- Prefer shorter moves into available gaps when resolving overlap. Check the entire recorded layout sequence before opening or appending revisions. Retry temporary Windows checkpoint file locks locally without repeating a server write.

- Pass proposed moves between MCP clients for independent review against a saved overview or package. Keep layout approvals local to each client.
- Compare saved overview and package positions over time in MCP. Preview undoing a single layout revision and preserve independent moves made since then. Verify a layout save at its own version if another client saves immediately afterwards.
- Verify a recorded save at its own commit after a restart. Keep later edits pending explicit adoption and reject repeated commit IDs across transfer history regardless of letter case.
- Pass a selective undo between MCP clients by reference. Verify the original change and obtain a fresh review on the receiving client before saving.
- Protect pending Flexo saves when a checkpoint is missing or belongs to another import. Reject a commit that differs from its parent only in UUID letter case.
- Check an incoming MCP proposal's existing element before requesting a ticket. Keep verified older history available across shorter comparisons on the same head.
- Check intermediate layout revisions in browser and MCP comparisons. A peer moving a symbol back to its original position can no longer hide a competing edit.
- Check up to 64 verified changes before transferring a browser draft that went stale before its first review. Keep the four-commit limit for a rejected confirmation.
- Open and save a shared package overview in the Flexo lab. Preview an arrangement for multiple definitions and shared types with the MCP layout tools.
- Support the Windows tar and npm launchers during engine preparation and audit checks. Keep source watching active when the checkout sits inside a parent sandbox directory.
- Verify a received MCP save against the model history when another writer advances the branch before readback. Return the original saved revision and identify the newer head separately.
- Compare Flexo revisions and pass a single model proposal between MCP clients for independent review. Follow up to 64 verified changes during a rebase and stop on conflicting edits, including edits later reversed.
- Let a warm Flexo tab reuse its versioned semantic engine during a gateway interruption. Keep API responses and model files out of the browser cache.
- Let a review-only MCP client preview and rebase changes without publishing them or displacing another client's pending approval.
- Wrap long overview names within their nodes. Offer a reviewed MCP layout that centers a parent over one row of children and checks the rendered labels.
- Inspect newer changes since opening an imported Flexo model, keeping local edits intact. Distinguish unapplied drafts and applied source edits from a copy awaiting download.
- Combine independent moves in a shared overview after a conflicting save. Both the editor and MCP require a new review before publication.
- Compare verified Flexo import revisions and stage eligible reversals as new changes. Preserve independent work when a peer saves before review.
- Share versioned diagram positions on the opt-in lab gateway. Check retained positions across model changes before saving a new layout.
- Read a synthetic Flexo import through MCP and optionally review and confirm model edits or layout changes. [Collaboration lab](README.md#work-together-on-an-imported-lab-model)
- Keep labels on separate branch segments in named overview trees with multiple children.
- Drag between compatible ports in a named interconnection diagram to preselect both endpoints for review. [Graphical authoring](docs/architecture/graphical-authoring.md)
- Reduce startup transfers in the local Flexo gateway by compressing browser engines and revalidating public assets. Model responses remain uncached.
- Review verified changes to an imported lab model after restarting the launcher. Enable saves by explicitly updating the local checkpoint.
- Wait for the desktop diagram fit before resizing the narrow workspace picker screenshot.
- Serialize local Flexo checkpoint updates across sessions and prevent a pending save from being replaced by a transfer.
- In checkpointed structure sessions, review a rejected edit against up to four verified successors, choose a local draft and request fresh approval before saving again.
- After a stale or busy Flexo save, compare the local draft with a fresh branch snapshot in the save dialog. The comparison is read-only.
- When a concurrent save locks the branch, the Flexo lab keeps local edits and asks the user to reopen the branch. A failed verification after a save still requires recovery.
- The Flexo lab blocks stale saves before transmission and preserves unresolved edits across restarts. Imported project edits now carry a unique save ID in the commit description. Recovery requires a server that retains it.

- The opt-in Flexo lab previews and checks one synthetic SysML file before creating a new project. Download the saved source of a verified branch, reopen imports after edits and verify interrupted writes on restart.
- The local Flexo launcher opens a selected branch commit as an editable copy using read requests only. A separate disposable Drawing exercise previews and verifies repeated conditional renames, typed additions and type changes. An optional structure mode adds custom part definitions, nested parts and whole-number attributes on a compatible lab server. The optional local project library reopens verified sessions and can start with an empty root definition in a user-named package.
- When opening a workspace tab fails, keyboard focus returns to the tab chooser after the editor finishes loading.
- The model overview reserves space for source attribute values inside both definitions and usages, keeping child nodes below the rendered rows.
- On narrow screens the source panel restores its split height after switching to source-only mode and back.
- Project overview skips synthetic attributes without a source location when listing authored values. This restores the rover overview with OpenSysML 0.14.1.
- The browser uses OpenSysML 0.14.1 for model queries and SysML Toolkit 0.14.0 for source edits and language assistance. The compressor, rover and traceability examples use default subject bindings where satisfaction supplies the subject. Existing models that bind a requirement subject with `=` and also specify `satisfy … by …` now report an error. Use `default =` if the satisfaction supplies the subject, or keep the fixed binding and omit the `by` clause.
- The development server now uses Vite 8.2.6 to address [GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7).
- Contributor checks now enforce React Hooks, complexity and function length rules through ESLint. [#64](https://github.com/Open-MBEE/sysml_view_editor/pull/64)
- Requirements diagrams now show the link from a requirement to its subject’s type after the OpenSysML upgrade. [#62](https://github.com/Open-MBEE/sysml_view_editor/pull/62)
- Contributors can now track changes on `develop` separately from verified sandbox deployments. The PR template includes a changelog reminder.

## 2026-12-15 — View scope and builder

Deployed [`291f448`](https://github.com/Open-MBEE/sysml_view_editor/commit/291f448b28a8bbd828fd3387d1daec3d1d0ef0f8) from `develop` · [PR #65](https://github.com/Open-MBEE/sysml_view_editor/pull/65)

- **Inspect view scope.** See which subjects a view selects and how many nodes and edges it renders. Search by name or file, filter by namespace and jump to declarations in unchanged files.
- **Build named views.** Combine multiple subjects, direct members or recursive members in one view. General views also support filters for parts, requirements and packages.
- **Review before applying.** Compare selected subjects with the open view, inspect the proposed SysML and preview supported diagrams before applying the change.

Verified on the hosted sandbox with browser tests for draft protection, filtered view creation, undo and redo, and saved positions after reopening.
