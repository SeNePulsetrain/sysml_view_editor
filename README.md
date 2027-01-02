<p align="center">
  <img src="docs/assets/readme-header.svg" width="1200" alt="OpenMBEE View Editor — author source, review changes and explore connected views" />
</p>

<h1 align="center">OpenMBEE View Editor</h1>

<p align="center">
  Work with SysML v2 source and diagrams in your browser.<br />
  Review graphical edits as source changes, and keep your project in local files.
</p>

<p align="center">
  <a href="#scope"><img src="https://img.shields.io/badge/Stage-Sandbox-d97706?style=flat-square" alt="Stage: Sandbox" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-2563eb?style=flat-square" alt="License: Apache 2.0" /></a>
  <a href=".nvmrc"><img src="https://img.shields.io/badge/Node.js-26.3.1-417e38?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js: 26.3.1" /></a>
  <a href="src/"><img src="https://img.shields.io/badge/Language-TypeScript-3178c6?style=flat-square&amp;logo=typescript&amp;logoColor=white" alt="Language: TypeScript" /></a>
  <a href="docs/architecture/README.md"><img src="https://img.shields.io/badge/Runtime-Browser-0f766e?style=flat-square" alt="Runtime: Browser" /></a>
</p>

<p align="center">
  <a href="https://openmbee-view-editor.vercel.app/app">Open live app</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="#examples">Examples</a> ·
  <a href="#modeling-engines">Modeling engines</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="SECURITY.md">Security</a>
</p>

---

> **Sandbox stage** — Actively iterating on the design and implementation. Features, interfaces and workflows may change. Not intended for production use.

[Try the hosted sandbox](https://openmbee-view-editor.vercel.app/app). Open a local project or choose **Load example** to explore the built-in model. The hosted app is deployed manually and may lag behind `develop`.

OpenMBEE View Editor brings source editing, named model views and reviewed graphical authoring into one local workbench. Open a multi-file model, inspect its structure and connections, review supported edits, then download the source and compatible diagram positions as one project.

**Source owns model semantics. Presentation owns geometry.** Renaming a part or connecting ports produces a reviewed source transaction; moving a symbol changes its position. The application runs locally in browser workers and requires no application backend.

<p align="center">
  <img src="tests/e2e/visual.spec.ts-snapshots/workbench-light-visual-linux.png" width="1200" alt="The editor showing the Inspection rover architecture, with files and named views in the left Explorer and the model in the central workspace" />
</p>

<p align="center"><em>Inspection rover: connected assemblies, declared component values and typed interfaces.</em></p>

Explorer has independent Files, Views, Documents and Model sections. Fold a section to make room without losing its state; the header Explorer toggle shows or hides the sidebar. New view and model expand/collapse actions remain separate from section toggles. Diagram selection reveals the Model owner chain without moving keyboard focus away from the diagram. Section expansion lasts for the current session and is not saved in project files. Model representation labels wrap to the pane width. High-contrast mode retains a selection marker separate from keyboard focus; reduced motion follows system preferences. See [verification](docs/verification.md) for targeted accessibility coverage and limits.

## Features

- **Add project files.** Use Files → Add file to create or import a `.sysml` draft without replacing the open project. Apply validates the complete source set; failed validation retains the previous model and every draft.
- **Expand diagrams.** Maximize diagram temporarily hides the surrounding tools; Restore diagram layout returns them. Fullscreen diagram uses browser fullscreen where supported; Escape exits browser fullscreen. Both retain the camera, selection and drafts.
- **Edit highlighted SysML source.** CodeMirror provides line numbers, bracket matching/closing, indentation, find/replace and draft undo/redo. Apply or discard changes, undo/redo accepted source transactions, and keep the last valid model when a draft fails validation.
- **Query the draft model.** Request engine-backed completion, symbol information and project-file definitions against the complete current source set.
- **Inspect requirement graphs.** Browse requirement definitions/usages, declared identifiers and documentation, typing, hierarchy and positive/negated satisfaction links. Follow exact source declarations; diagram links do not report executed test results.
- **Read authored attribute values.** See source expressions on attribute nodes, general-view card previews and effective structural compartments, with full expressions and provider declarations in the Inspector. Unresolved binding or precedence cases are explained rather than displayed as calculated values.
- **Open source-defined views.** Navigate named SysML views independently of the active source file. Inspect nested and inherited parts, typed inherited ports and resolved connection endpoints.
- **Read generated documents.** Open document definitions (`part def` specializations of `DocumentQueries::Document`) next to named views. The embedded OpenSysML engine plans, evaluates and renders them; headings, table rows and inline references reveal their source declarations, and `Diagram` blocks mount the editor’s native view renderer.
- **Navigate source issues.** Open an issue’s reported file and line in the source editor. Missing or stale locations are explained while drafts and the last valid diagram are retained.
- **Browse the model hierarchy.** Expand packages, definitions and declared members in the Model tree. Selection updates the current element; **Inspect selection** opens the bottom inspection panel. Inspect type/kind labels; use arrow keys, type-ahead and Enter/Space to navigate and select.
- **Review graphical changes.** Rename parts, create native views, add typed part usages and connect compatible directed ports through an exact source-change preview.
- **Preserve compatible layouts.** Keep verified symbol positions across supported edits, including inactive views. Unsafe identity mappings are reported and arranged again.
- **Keep projects portable.** Download applied source, unfinished drafts and compatible diagram positions together; reopen the bundle or import multiple SysML files.
- **Recover unfinished work.** Inspect the saved copy’s time, files, draft status and source sizes before restoring or discarding local browser recovery. Competing-tab conflicts explain that Retry only inspects the saved copy and keeps the current project open.
- **Arrange your workspace.** Keep the model central, open source on the right and inspection below, or focus a single surface. Independent panel toggles, maximise/restore and keyboard-resizable dividers preserve editor and camera state. Properties, Relationships and Issues share the bottom dock.
- **Choose your appearance.** Use Light, Dark or Follow system, six diagram palettes and custom muted element colors. Theme and panel preferences stay in the browser.

Structural, native requirement and bounded action/state workflows have real-engine browser coverage. Use-case, mixed, sequence and geometry renderers remain unavailable; behavior diagrams do not execute or simulate models. Generated documents are read-only: there is no inline text editing, publication or Flexo MMS export, and PDF/AsciiDoc output is unavailable in the browser. See [capabilities and limits](docs/capabilities.md) and [local verification](docs/verification.md) for the implemented scope.

In the source editor, use **Ctrl+F** / **Cmd+F** for find/replace and **Ctrl+Z** / **Cmd+Z** for draft editing undo; **Ctrl+Y** / **Cmd+Shift+Z** redo draft edits. **Tab** moves focus out of the editor. Toolbar **Undo source** / **Redo source** operate on accepted model revisions. Highlighting is lexical; the pinned engines still validate source when you apply it. Use **Ctrl+Space** for engine-backed completion, **F1** for symbol information and **F12** for project-file definitions; pointing at a symbol also requests hover information. Queries use the complete current draft source set. Unsupported completion edits and stale replies are rejected. **Format source** updates the current draft; applying remains explicit. Inline diagnostics remain future work.

**Arrange Source and Model:** the panel controls independently toggle Explorer, right-side Source and bottom inspection. Focus model temporarily hides supporting panels; Restore workspace returns to the previous layout. Each panel can maximise, restore and close. Source only / Source + Model / Model only remain available. At narrow widths source stacks below the model and Explorer yields space while source is open. Panel preferences stay in the browser, independently of portable project files.

**Browse with tabs:** named views, temporary explorations, requirements representations and documents open workspace tabs. Source files have their own tab strip. Closing a tab retains project drafts; one tab remains open in each strip. Switching source files retains their draft undo and scroll state until source is replaced or the project changes. Workspace tabs and model back/forward history are session-local. Project overview and Explore selection use the existing supported exploration scopes; no hidden view declarations are authored. Use the scope breadcrumb to choose another package or part; the adjacent Ownership overview/Structure control changes its presentation. Scope details are shown once, and the chooser opens on demand. The home icon opens Project overview. Source history, Apply/Discard and language actions remain in the Source header. A Draft badge beside a filename describes that file only, while Apply/Discard affect all project source drafts.

**Read inspection values:** select an element and choose **Inspect selection**. Declared expressions are visible in value cards; expand **Declaration details** for their declaration and provider. These are authored expressions, not evaluated values. Explorer section counts include collapsed model descendants.

**Read large views:** large authored trees and interconnections open at a readable scale when fitting the whole graph would reduce zoom below 60%. Pan to continue, choose **Fit view** for an overview, or select a diagram occurrence and choose **100%** to read it. These camera actions preserve source and saved symbol positions.

## Quick start

### 1. Install and run

Use **Node.js 26.3.1** from [`.nvmrc`](.nvmrc) and **npm 11.16.0**. From the repository root:

```bash
npm ci
npm run dev -- --host 127.0.0.1
```

Open the URL printed by Vite. The first dev/build verifies and prepares checksum-pinned browser engines. It needs network access, `tar` and disk space for the Go build cache. Preparation detects a local Go 1.27.3 install (`SYSML_GO` overrides detection); without one, Linux x64 and macOS arm64 download the pinned Go 1.27.3 toolchain into ignored `sandbox/`, and other platforms require `SYSML_GO` pointing at that Go version's binary. Later runs verify and reuse prepared assets. See [engine preparation](engine-bridge/README.md).

Vite excludes generated `sandbox/` contents and prepared `static/vendor/` binaries from development watching; app sources remain watched. If an older dev process reported `ENOSPC` from those directories, restart it with the current configuration.

### 2. Open the app or try an example

The landing page offers **Open app** and **Try an example**. `/app` opens a project launcher with **New project**, **Open files or project**, **Load example** and **Local recovery**. No model loads implicitly. New projects stay marked modified until downloaded.

Choose **Load example** to open the **Inspection rover** in **Model only** arrangement. Six source files describe four connected assemblies, declared component values, an inspection mission, operating states and quantitative requirements.

Explore the named views **architecture → mission → lifecycle → requirements → definitions**. Choose **Guide** in the project header for a tour of the editor controls. The opening diagram includes a 480 Wh battery, two distinct drives, lidar, controller, camera and radio. Declared values, successions and satisfaction links are model content; the app does not execute or simulate them.

1. Open a named view in Explorer or use **Open workspace tab** (+). Switch opened views, project-wide Requirements/Traceability, and documents in the single workspace tab strip.
2. Choose **Show Source** to open source on the right; selecting a file keeps the active diagram open. Choose **Inspect selection** when you need element details.
3. Edit source and choose **Apply source**. Invalid drafts retain the applied model and appear in **Issues**.
4. Choose **Download project** to preserve sources and arranged view geometry.

[Take the rover tour](examples/inspection-rover/README.md). The launcher offers **New project**, **Open files or project**, and the rover example. The compressor sources remain in the example library for explicit imports and regression coverage.

### Inspect and build a named view

In a named diagram, click its representation label (for example, **Structure** or **Overview tree**), or choose **Inspector → Relationships → View scope**. The inspector separates the subjects selected by OpenSysML from the nodes and edges in its rendering. A single exposed definition can expand into several nodes. Search by qualified name or file, narrow the results by namespace, and select a linked name to inspect it. The file button reveals the declaration when the corresponding source is unchanged.

Choose **New view** in Explorer or **New view of selection** in Properties. Pick a source package, representation and one or more exposures. Use **Subject only** and **Direct members** in separate rows to show a definition and its children. For a general view, choose a filter and check the generated SysML.

**Review source** evaluates the candidate and compares its subjects with the open view when both report qualified names. **Preview diagram** opens a read-only rendering for supported, nonempty results. **Edit view** returns to the controls. **Apply change** commits the reviewed source locally and opens the new view. Cancel leaves the project unchanged.

### 3. Try graphical authoring

Use **Open** to select both SysML files from [`examples/assembly/`](examples/assembly/), then open `structure`:

- Select a part in Model or the diagram to review a rename.
- Choose **New part** in the diagram or **New part in selection** in the Inspector. Select an owner, name and existing part definition, then review and apply the change.
- Drag an output or inout port by its label or square to a highlighted destination. Check both endpoints in **Connect ports**, then review and apply the connection. Press Escape to cancel a drag.
- You can also choose **Connect ports** directly or select a directed port and choose **Connect selected port**.
- To change a connection in a local project, select its line in a named interconnection diagram. Use **Inspect selection** → **Edit connection** to choose a different source or target port, or remove the connection from the model. Review the source change before applying it. **Undo source** restores the previous connection. This supports [plain named port connections](docs/architecture/graphical-authoring.md#supported-subset-and-preservation).
- Use source undo/redo, switch views and download/reopen the project to continue working.

Connection creation currently requires explicit compatible directions and identical resolved port types. Conjugated and ambiguous endpoint paths are unavailable for graphical creation. [Authoring workflow and supported subset](docs/architecture/graphical-authoring.md).

### 4. Inspect requirements and source

Choose **Requirements table** above the diagram to browse applied requirement identifiers, documentation and declared links; search or sort the rows and export CSV. **Traceability matrix** shows satisfaction or verification declarations against linked elements, including explicitly negated links. These are read-only views, not executed verification results. Inspect a requirement row or select a diagram link and choose **Inspect selection** to open its details. Choose **Open source** there to navigate to its declaration; apply or discard a changed draft in that file first.

In the source pane, **Find references** (also Shift+F12) lists project reference locations. **Format source** formats the current draft with Toolkit. Formatting supports local editor undo; **Apply source** validates and accepts it into source history. Failed or stale queries retain your work.

## Examples

Open all `.sysml` files from one example folder together. Each project has its own named views and recorded visual targets.

| Project                                                                                                                                                                 | Explore                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| [Smart air workshop](examples/air-compressor/README.md)                                                                                                                 | A complete nine-file example spanning structure, requirements, behavior and geometry; a legacy import and regression fixture |
| [Nested assembly](examples/assembly/)                                                                                                                                   | Nested ownership, repeated usages, inherited ports, a connection and reference notation; the focused authoring fixture       |
| [Parts](examples/parts/), [ports](examples/ports/) and [packages](examples/packages/)                                                                                   | Shared definitions, usage contexts, conjugation, imports and exposure                                                        |
| [Requirements](examples/requirements/), [use cases](examples/use-cases/), [actions](examples/actions/), [states](examples/states/) and [sequences](examples/sequences/) | Source constructs and named views, including explicit unavailable-renderer cases                                             |
| [Complete example library](examples/README.md)                                                                                                                          | Comments, documentation, filters, empty views and per-view support gaps                                                      |

Engine evaluation, application rendering and intended visual quality are recorded separately. Passing an example does not establish full SysML v2 conformance.

Read generated documents from Explorer with source-linked content and embedded native named views. Documents are read-only; editing, PDF export and publication remain follow-ups.

## Modeling engines

The editor uses both OpenSysML and SysML Toolkit locally as WebAssembly in disposable browser workers:

| Engine        | Role in this editor                                                                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenSysML     | Parses and validates source, resolves declarations and types for model inspection, and evaluates named SysML views into semantic diagram data.           |
| SysML Toolkit | Proposes source transformations for rename, new view, new part and connect ports, returning edit evidence used to preserve compatible diagram positions. |

- **Apply source:** OpenSysML parses and validates the edited source; affected views are reevaluated.
- **Graphical authoring:** Toolkit proposes a source change, OpenSysML validates the complete result, and the workspace checks the command's intended outcome before review and acceptance.
- **Move symbols:** only presentation geometry changes; moving a symbol does not transform semantic source.

React Flow draws the interactive diagrams and ELK supplies automatic layout. The workspace owns drafts, transaction acceptance, undo/redo and layout-preservation rules. See [engine pins, preparation and provenance](engine-bridge/README.md) and the [workspace architecture](docs/architecture/README.md).

## Projects and workspace

Use **Projects** to return to the launcher and **Resume project** to continue. The live workbench stays mounted while you browse the launcher or landing page, retaining source drafts, accepted history, selection and diagram state. A full reload starts at the launcher; existing browser recovery is offered explicitly. Landing and app share one appearance preference controller.

Models without named views open a temporary project overview. Choose **Explore model** in the diagram’s view selector to browse project/package scopes or an explicit part definition/usage, with separate scope and representation controls and a full qualified scope caption. Overview boxes show package/ownership hierarchy; parallel declarations have separate relationship labels. Exploration uses applied source, preserves drafts and saved named-view positions, and does not persist its scope or allow graphical edits. Typed usages do not automatically expand their type’s internals. Folder write-back remains planned. Imported files are local copies. The [optional Flexo gateway](#open-a-local-copy-from-flexo) reads a selected branch commit.

**Download project** saves one `.sysml-project.json`; **Open** accepts that bundle or multiple `.sysml` files. Downloads do not write back to the imported folder. **Local recovery** keeps one recovery copy in this browser using IndexedDB, including applied source, unapplied drafts, diagram positions and the active file/view. On reload, choose **Restore recovery** or **Discard recovery** before new work can replace that copy. The dialog can disable local saving or retry storage failures. Browser storage can be cleared; retain downloaded projects as portable backups. Restored work remains modified until downloaded. With saving enabled, returning to a clean project clears this session’s older recovery; a competing tab cannot silently overwrite a newer copy.

| Data                                                             | Where it lives                                              |
| ---------------------------------------------------------------- | ----------------------------------------------------------- |
| Applied source, unapplied drafts and compatible symbol positions | Downloaded project bundle                                   |
| Unfinished project plus active file/view                         | One local IndexedDB recovery copy; explicit restore/discard |
| Theme, palette, custom colors and panel arrangement              | Browser preferences; separate from project content          |
| Undo history, selection and camera                               | Current session; not restored from the project bundle       |

Drag a divider or focus it and use arrow keys to resize a panel. Use the header toggles to reopen collapsed tools, open **Issues** from the footer, or use **Workspace layout** to reset the arrangement. Below 900 px, the source/diagram split becomes vertical. [Panel behavior](docs/architecture/workbench-layout.md).

Use **Appearance** for Light/Dark/System, palettes and custom muted fills. Preferences never modify source, project files or model undo history. [Design system](docs/design-system.md).

## Development

Use the committed npm lockfile and the Node version in `.nvmrc`.

If `just` is installed, the root `justfile` provides shortcuts for the npm scripts. Run `just` to list commands:

```bash
just install                        # npm ci
just dev --host 127.0.0.1
just check
just build
just install-browser
just test-e2e --project=functional --grep 'downloads and reopens'
just preview --host 127.0.0.1
```

Script names containing colons use hyphens in recipes: `just engines-prepare`, `just check-architecture`, `just examples-index`, `just test-examples` and `just test-e2e`. Recipes with arguments forward them to the underlying command, preserving quoted values. Node selection and npm scripts remain unchanged; `just` is optional.

```bash
npm run check                       # formatting, architecture, types and unit checks
npm run build                       # prepare engines and build static output
npm run audit                       # strict audit with documented expiring dev exception
npx playwright install chromium
npm run test:e2e                    # fresh build, real engines and visual comparisons
npm run preview -- --host 127.0.0.1
```

PR CI runs all fast checks plus the critical browser workflows, adding visual comparisons for code changes. Full browser coverage runs weekly, manually and for release/main/hotfix PRs and pushes. Run `npm run test:e2e -- --project=functional --grep @critical` to reproduce the smaller browser gate; `npm run test:e2e` still runs everything. See [CI coverage](docs/testing.md#ci-coverage) for selection and deferred coverage.

Functional checks can use installed Chrome with `PLAYWRIGHT_BROWSER_CHANNEL=chrome npm run test:e2e -- --project=functional`. Visual comparisons always use bundled Chromium and reviewed platform-specific baselines. The browser suite starts its own fresh production server; port **4175** must be free. See [browser testing and baseline review](docs/testing.md).

Production hosting must serve `index.html` for direct `/app` navigation while retaining normal asset paths; use the SPA fallback for your hosting provider. `/app/?example=1` is canonicalized to `/app` before the explicitly requested example opens, and reload does not repeat that opening action.

For example changes, run `npm run test:examples`; use `npm run examples:index` after updating the catalog. `npm run format` formats owned source and docs; `npm run lint` checks formatting, the ESLint React hooks and complexity rules, and architectural imports. Existing violations are recorded in `eslint-suppressions.json`; remove entries with `npx eslint . --prune-suppressions` as the code is fixed rather than adding new ones. Keep temporary files, reports and captures under ignored `sandbox/`.

## Documentation

Start with the [documentation index](docs/README.md) for current capabilities, architecture contracts, design conventions, testing evidence and planned work. Engine preparation and provenance live in the [engine guide](engine-bridge/README.md); model fixtures and visualization targets live in the [example library](examples/README.md).

## Scope

This implementation supports a bounded source/structure editing workflow. It does not claim complete SysML v2 language, notation, execution or interchange conformance. Owned-port boundary notation, effective conjugated directions, behavior renderers and broader editing commands remain explicit gaps.

## Open a local copy from Flexo

The local gateway compresses large browser engines and scripts when the browser accepts gzip. For up to a day the browser can reuse the versioned OpenSysML runtime and its bundled worker in an already open tab. This can let **Apply source** finish during a server interruption. Browser caches may be evicted. Before a pause, use **Download project** to keep both source and drafts. If the gateway disconnects, leave the tab open, restart the same gateway and check for updates before requesting a fresh review. Other public build assets require revalidation. The launcher and Flexo API responses retain `Cache-Control: no-store`.

On a trusted, single-user machine, build the editor with `npm ci` and `npm run build`. Supply a short-lived, read-only bearer token in the server process environment as `FLEXO_TOKEN`. Never put it in a browser URL, a Vite variable or a tracked file. Run `npm run preview:flexo` and visit `http://127.0.0.1:4180/app`. The ordinary static build and preview do not connect to Flexo.

The optional Node server expects the Flexo SysML v2 API with generated notation enabled at `http://127.0.0.1:8083`. Use `FLEXO_URL` for another HTTP or HTTPS port on 127.0.0.1 and `FLEXO_PORT` to change the editor port. Both services must stay on loopback. Local processes that can access the editor port can read data with the gateway's permissions. Do not expose this service on a shared network. Stop it with Ctrl+C.

1. Choose **Open from Flexo**, select the project and branch, and check the commit ID and element count. A new selection resolves the branch head once and reads each element page and the generated text from that commit.
2. Choose **Open local copy** to import `generated.sysml`. The editor checks the source before replacing the current model. If the current project has unsaved changes, download it first or decline replacement.
3. Edit locally and use **Download project**. Flexo stays unchanged. Browser recovery can store a local copy. The project header shows the session's source branch and commit. The downloaded file preserves the editor project, not the repository connection or server IDs as a separate record.

This import is limited to Flexo's UUID-based API, up to 1,000 pages and 50,000 entries per collection, 16 MiB per JSON response and 5 MiB of UTF-8 source. The default page size is 100 (override with `FLEXO_PAGE_SIZE` from 1 to 100). A read times out after 30 seconds. Generated notation may omit original file boundaries, comments, diagram positions and unsupported data. A successful import does not establish a lossless round trip.

To open a project with exact library versions, use the [pinned library workflow](docs/flexo-libraries.md). It covers the optional read-only gateway flag, offline files with multiple named sources, and the local command to check a candidate library version. An ordinary checkout stops when it detects a project binding. A separate [library update launcher](docs/flexo-libraries.md#review-and-change-a-direct-binding-on-a-disposable-branch) can review and conditionally change one direct binding on a disposable branch. The same launcher accepts [local proposals](docs/flexo-libraries.md#propose-a-version-change-from-more-than-one-client) from separate MCP clients for browser review. [Team review](docs/flexo-team.md) separates proposal accounts from reviewers and records decisions across restarts. On the drawing launcher, [review a reversible model change](docs/flexo-model-changes.md) or [improve an overview layout](docs/flexo-layout-quality.md).

For publication and identity preservation, see the [integration research](docs/research/openmbee-flexo-mms.md) and [roadmap](docs/next-steps.md#4-flexo-checkout-then-reviewed-publication) for the proposed direction.

### Optional Drawing exercise

Use only a disposable local lab. The normal Flexo launcher remains read-only. The separate `npm run preview:drawing` command starts a session for one synthetic model by default. Only verified lab projects can receive writes. Closing the preview leaves the test project on the server.

- Build the editor and provide a writable lab token through `FLEXO_TOKEN`. Use a conditional-commit API on `127.0.0.1:8183` with the matching Layer 1 transaction check. This experimental setup requires server changes. The gateway expects `Flexo-Branch-Precondition: if-match` and a strong ETag. An unpatched server may create an empty project before the capability check fails.
- To enable additions and type changes set `FLEXO_DRAWING_CONVERT=1`. Serve the matching OpenSysML Connect method `POST /sysml.SysMLService/Convert` locally at `127.0.0.1:5182`. The conversion service receives no bearer token. It must reproduce the checked-out graph before adding anything.
- By default each launch creates a new Drawing. With conversion enabled, set `FLEXO_DRAWING_CONTINUE=1` to return to the same lab project. The first run records a checkpoint in ignored `sandbox/drawing/checkpoint.json`. Treat this file as private. It contains IDs, names, source and the verified branch version. Restarting checks the project, default branch, seed, head, ETag, complete graph and generated text. If verification fails, inspect the branch and keep the checkpoint. Omit the continue flag to start a separate exercise.

1. Visit `http://127.0.0.1:4181/app`. Choose **Open from Flexo**, select the listed Drawing project and its branch, then **Open local copy**.
2. Choose **Edit drawing**. Rename `mark` to `startPoint`, or choose **Add part**, select **Ring** and name the new part `endPoint`. Choose **Review source**, then **Apply change**. This changes only the local copy. To change an existing type, choose the part and the other type. Use **Prepare type change**, inspect the local draft in `generated.sysml`, then choose **Apply source**. You can also edit that file directly.
3. Choose **Save to Flexo**. Check the branch, base commit, element ID and change. **Cancel** leaves the server unchanged. **Confirm rename**, **Confirm addition** or **Confirm type change** submits only the reviewed operation. Reviews expire after five minutes.
   If the branch has moved or another writer holds the lock, choose **Compare with Flexo**. The editor reads a fresh snapshot of the same branch and shows the range from the first to the last differing line. **Show full source** includes unchanged lines. Generated Flexo notation can include identity annotations or formatting changes. **Refresh comparison** reads the branch again. Both actions leave the draft and server untouched. A lost response still requires separate verification.

#### Resolve a rejected lab save

With structure mode and a private checkpoint, a rejected confirmation can be checked against up to four successive commits on the same branch. Each commit must contain one supported edit. Download a copy before switching projects or closing the editor.

1. Choose **Compare with Flexo**, then **Check transfer**. If you dismiss the dialog, **Resolve conflict** lets you start the comparison again in this session. Keep the reviewed edit applied. A changed draft must be restored before it can be transferred.
2. The gateway checks each predecessor, graph, element identity and source, including intermediate versions. The comparison then uses verified editable source so generated notation cannot hide the actual difference. Expand the previews and choose **Keep my change** to apply your edit on top of the newer version, or **Use Flexo source** to take the server version. Edits to the same field require an explicit choice. A name collision or an edit already applied in an intermediate version can leave only the server option. If the sources already match, updating the base is sufficient.
3. The choice updates the local checkpoint and draft. If the draft changed, inspect it and choose **Apply source**. To publish a remaining edit, choose **Save to Flexo** and confirm the new review against the newer commit. No transfer action submits a model change.

A transfer ticket expires after five minutes. If the branch moves again, refresh the comparison. A longer or unverifiable history or a pending write stops the transfer. Keep the local project and inspect the server before continuing.

4. Once the header shows the verified commit, try another change. Use **Download project** to keep local source, drafts and diagram positions. The download does not carry write access. Returning through the ordinary read-only launcher shows the server notation, including generated identity annotations.

With conversion enabled, each save accepts one rename, one switch between `Dot` and `Ring`, or one new typed part at the end of `Drawing::Canvas`. Keep the initial two parts and add up to ten more. Use a unique identifier of 1 to 64 ASCII letters, digits or underscores starting with a letter or underscore, subject to engine validation. Additions cannot reuse the original name of a renamed part because that name already identifies an element. Both short and qualified types such as `Ring` and `Drawing::Ring` are supported. Flexo shortens the qualified type in generated notation. The editable projection preserves the source spelling and omits only verified identity annotations.

With `FLEXO_DRAWING_STRUCTURE=1` in addition to conversion, the lab also supports custom part definitions and integer attributes. Use a separate lab directory and an API that preserves the OpenSysML `sysx:mappingValues` object for attributes. If the server has no such support, stay in the standard exercise.

1. Choose **Edit drawing** and **Add part definition**, enter `Frame` and choose **Prepare definition**. Inspect the draft, choose **Apply source** and then **Save to Flexo**. Check the owner and confirm.
2. In **Edit parts**, choose `Canvas` as owner and add a part of type `Frame`. Save this change separately. Choose `Frame` as owner to add a child part. Nested operations prepare a source draft.
3. Choose **Add attribute** and the owner `Frame`. Enter `size` and a whole number from 0 to 999999. Apply and confirm it, then use **Change attribute** to update the value. Changes to a definition affect all its usages.

The extended exercise allows four new definitions, twelve part usages including any initial parts, and eight attributes in total. Add members at the end of their owner. Names must be unique within that owner and must not hide a definition. Type references must resolve without cycles. The gateway replays exactly one edit, reconstructs the full model with the original identities, and compares it with a separate Toolkit import before requesting a conditional commit. Deletions, formatting edits, arbitrary projects, multiple operations per confirmation and server-side diagram storage remain outside this exercise.

To work with several independent synthetic projects, enable conversion and structure mode, leave `FLEXO_DRAWING_CONTINUE` unset and set `FLEXO_DRAWING_LIBRARY=1`. The library reopens the original checkpoint as **demo** when present. Set `FLEXO_DRAWING_NEW=blue` for one launch to create a new project with the local alias **blue**. Unset it before restarting. Choose a project and branch in **Open from Flexo**. Each project keeps its own branch, source, identifiers and confirmation tickets.

For an empty model, set `FLEXO_MODEL_PACKAGE=Garden` and `FLEXO_MODEL_ROOT=Plot` alongside a new alias such as `FLEXO_DRAWING_NEW=garden`. Provide both names only on creation and unset all three variables on subsequent launches. Choose distinct, valid SysML identifiers of up to 64 ASCII letters, digits or underscores, starting with a letter or underscore. The package name `Drawing` is reserved for the original exercise. Without custom names, a new alias uses that original template.

The example starts with one empty `part def Plot;` inside `Garden`. Choose **Edit drawing** to add a definition such as `Tree` or to add an integer attribute to the root. Save each change separately. After saving a definition, use **Edit parts** to add a typed usage to the root or another definition. All references must stay inside the package. The root is a container and cannot be selected as a type. The same limits apply, with no predefined parts counted against the limit of twelve. Editable source is limited to 3,500 characters. Neither the package nor the root name can be changed after creation.

Use at most eight additional aliases of 1–24 lowercase ASCII letters, digits or hyphens, beginning with a letter. The alias `demo` is reserved. Aliases live in private directories under `sandbox/drawing-library/` and do not rename the server projects. Missing or unverifiable checkpoints are skipped with a terminal warning. If creation was interrupted the alias stays reserved. Check the server before attempting another creation. A restart without a new alias never creates a project. An empty library requires the explicit import mode below.

On confirmation the gateway checks both the branch head and its strong ETag again. A mismatch stops the save before transmission. The gateway still sends the original `If-Match` and requests validation because another writer may commit after that check. It compares all resulting IDs and payloads, the compact graph, generated identity annotations, commit predecessor and branch version. A conflict blocks further writes until the branch is reopened or a [transfer](#resolve-a-rejected-lab-save) succeeds. An uncertain result always blocks writes from that copy. Download your local work and inspect the server before continuing. Never assume a lost response means the change failed. See the [verification steps](docs/testing.md#flexo-exercise) for conflict and restart checks.

### Import a synthetic SysML file

In the same isolated structure lab, enable `FLEXO_DRAWING_CONVERT=1`, `FLEXO_DRAWING_STRUCTURE=1`, `FLEXO_DRAWING_LIBRARY=1` and `FLEXO_MODEL_IMPORT=1`. Leave the creation, custom name and continuation settings unset. Use the same conditional API and converter as above. The library can start empty and restarting it does not create projects.

1. Choose **Import to Flexo** and select one synthetic UTF-8 `.sysml` file of at most 16 KiB. Check the formatted text and enter an unused alias. This preview runs locally. The first definition is the root. The following example declares a local type and uses it inside that root.

   ```sysml
   package Orchard {
       part def Plot {
           part apple : Orchard::Tree;
           attribute width = 8;
       }
       part def Tree;
   }
   ```

2. Choose **Check with Flexo** to send just the alias and formatted text to the local gateway. It checks the graph and notation with both engines. Inspect the element count. **Cancel** leaves the repository unchanged. **Confirm import** uses a single-use ticket valid for up to five minutes to create a new project. It cannot target an existing project.
3. Choose **Open from Flexo**, select the alias and branch and check the commit. **Download .sysml** exports only the verified saved source. **Open local copy** opens a working copy. To keep drafts or layout, use **Download project**. Importing the source again under a fresh alias creates independent history.

Use a single package other than `Drawing`, up to five definitions including the root, twelve typed parts and eight integer attributes (0 through 999999). Use either simple or package-qualified local references. Do not instantiate the root, create cycles or use duplicate member names in one definition. Formatting normalizes whitespace and retains declaration order. The formatted source must fit in 3,500 characters. Unsupported input such as comments, metadata, multiple packages and external references stops the import.

Use a conditional server that preserves commit messages for imported projects. This was exercised with Layer 1 0.3.2 and the local conditional-write patches. Each reviewed edit to an imported project appends a random `[save UUID]` to the commit description. This identifier is visible in history and distinguishes equal edits by independent writers. It is not a credential. A server that drops the description may accept the write but leave the editor unable to confirm it.

#### Reopen an import after a pause

If the branch changed while the launcher was stopped, **Open from Flexo** can show up to four verified new commits for a file import. Choose **Review source versions** to inspect the saved source, each intermediate commit and the current source.

- **Open local copy** without an update keeps edits local. **Cancel** leaves the checkpoint in place.
- **Update local checkpoint** records the inspected version on this device. The launcher checks the branch again, then refreshes the preview. Choose **Open local copy** to work on that version and review any new save separately. Updating the checkpoint never writes to the model server.
- If the branch changes again or the five-minute review expires, read the branch again or restart the launcher. Longer histories and changes that cannot be verified remain unavailable. A pending save requires its own receipt check before this workflow is available.

The gateway keeps source and identifiers in private local checkpoints. It uses up to 100 elements per page and allows up to 90 seconds per paged read, with a 30-second limit per request. On a lost response, keep local work and restart the launcher. For imports and their subsequent edits it verifies the saved intent against the branch, history and complete element payloads without replaying writes. A restart that still sees the old branch head cannot rule out an in-flight save. The pending edit stays locked until a later restart can verify the exact successor and its save identifier. Legacy pending edits without an identifier require manual inspection. A missing checkpoint with a pending save blocks creation of a replacement project. Recovery checks the project, branch and import origin before replacing an existing checkpoint. If the confirmed checkpoint was already written before a crash, the launcher checks its receipt at the recorded commit even when the branch has since advanced. Up to four newer verified commits still require a separate checkpoint review. A lost response without a confirmed checkpoint still requires the pending save to be the direct successor at the branch head. Existing completed checkpoints are unchanged. If the project identity was never received, the branch diverged or verification fails, the alias can remain reserved and unavailable. **Open from Flexo** warns when projects are hidden. The launcher lists skipped aliases. Inspect the lab before any further import. Never delete a checkpoint to force a retry.

Each local checkpoint update holds a short-lived `checkpoint.lock` directory. Two launchers sharing the same directory cannot both replace a version or transfer across a pending save. If a crash leaves this lock behind, stop all launchers using the directory, back up the entire private directory and compare the checkpoint and any pending record with the server. Only after ruling out an active writer, remove the empty lock directory and restart for verification. Keep pending records intact.

## Work together on an imported lab model

Use the [synthetic file import](#import-a-synthetic-sysml-file) in a trusted, isolated test environment. Keep the same gateway and private library for all clients. Use a disposable project such as the Orchard example with the alias `orchard-demo`. The ordinary preview has no editing endpoint. The gateway holds the server credential. Anyone able to use its loopback port can act with the enabled lab permissions. Keep it off shared networks and keep credentials out of client configs. Do not use proprietary models.

### Compare and undo one change

Open the alias and branch with **Open local copy**. Choose **Version history** for the saved model. Select a commit to compare the changed fields or the full source. **Older changes** loads four more steps at a time, up to 16 pages. The gateway verifies the chain against the current branch and import. Reopen the branch if a check fails. Never infer that a failed read means there are no changes.

For these imports, the header distinguishes a local draft, an applied source change and a copy that has yet to be downloaded. Those labels compare against the **local base**. They cannot tell whether another client has saved since you opened it.

Choose **Check for updates** in Version history, including after a failed history check. This reads the latest branch on request. When it has advanced, the editor verifies up to 16 pages back to the exact base commit and source, then shows only the intervening changes. It leaves local drafts, the comparison base and the server alone. If the chain cannot be verified, download the local project before reopening the branch.

Choose **Compare diagrams** to evaluate the before and after models on demand, with the selected declaration highlighted where available. To recover a full source revision, expand **Download a full .sysml copy**. Check the file locally or import it under a new alias through the normal confirmation flow. This creates a separate project with new identities and its own history. A source export excludes positions and unsaved drafts.

If the branch moved before your first review, choose **Compare with Flexo** and **Check transfer**. The browser checks up to 64 changes across verified history pages. Inspect the commit count and the combined source before keeping a change. The result is a local draft and still needs a fresh review to save. A rejected confirmation with a gateway ticket retains its separate four-commit limit.

**Prepare reversal** stages a local change for an eligible rename, type or value edit. For example, restore the previous width after a different author renamed a part. Check that the part keeps its new name. Apply the draft, inspect **Save to Flexo**, then confirm to append a new commit. No branch pointer is moved. Local changes, later edits to the same member, additions and unverified transitions can prevent a reversal.

### Share a diagram

Set `FLEXO_SHARED_VIEWS=1` on the import gateway. Select a branch in **Open from Flexo**, expand **Shared views**, choose a part definition and open its interconnection or overview. Choose **Package overview** to see how definitions and members relate across the package. The editor generates a separate view document. Move symbols and use **Save layout** to review and confirm positions. Changing or drafting source blocks this action. Use **Download project** to keep local work.

The gateway stores immutable position revisions under `sandbox/drawing-views/`, keyed by project, branch, model commit, owner and diagram type. They are separate from Flexo model commits. Back up this directory with the private library. Other gateways need access to the same storage and hard-link support to see these revisions. Earlier revisions can be opened and saved as a new layout. When a peer saves first, keep your copy and reopen the view before deciding how to proceed.

If two people move different symbols in the same saved overview, the second save stops. Choose **Compare moves**, then **Open combined layout** to inspect both sets of positions locally. Save and confirm again only after checking the diagram for overlaps. The browser and MCP check every intervening saved layout, up to 64 versions. Competing moves on the same symbol require a decision, even if a peer moved it back to its original position. A missing revision stops the comparison. A first automatic layout, a deliberately opened older layout, a changed model or a nested structure cannot be combined this way.

On a new model commit with no saved layout, choose **Check earlier model layouts**. The editor looks back up to four verified changes and replays source reconciliation from the nearest saved layout in a separate workspace. It shows the number of retained positions. Inspect the result, including automatically placed symbols, before choosing whether to save. A symbol number alone cannot establish that its declaration survived an edit.

### Connect local clients over MCP

Start one stdio process per client in this repository. Leave the import gateway running on IPv4 loopback port 4181. Use the same alias in each process. The default tools are read-only.

```sh
node scripts/flexo-mcp.mjs orchard-demo
node scripts/flexo-mcp.mjs orchard-demo --review-only --enable-views
node scripts/flexo-mcp.mjs orchard-demo --allow-writes --enable-views
```

Use `--review-only` for a client that proposes changes. It can review and rebase edits, preview eligible reversals and optionally render layout proposals. Model proposals use the gateway's ticket-free preview endpoint. They leave pending writer approvals in place. The process cannot invoke `commit_change` or `save_layout`. To share a proposed edit, pass only the returned `proposal` object to the other client. Reviews and tickets belong to one process. Do not combine `--review-only` and `--allow-writes`.

This setting controls the tools in this adapter. Anyone who can reach the gateway directly or launch a different command can act with the gateway's permissions.

The optional view tools require the shared view setting, a matching editor build and Playwright Chromium. Give the client only its command and arguments. Treat model data as untrusted. A writable client can confirm its own review. The confirmation field does not enforce human approval. Set the client's approval policy accordingly.

1. Call `read_model` and use the exact returned commit as `base`. Use `get_history` to see verified edits. Read older pages in sequence at that base.
2. With reviews or writes enabled, call `review_change` with that base and, for example, `kind="value"`, `owner="Plot"`, `name="width"` and `value="9"`. Check the proposed delta. For an eligible reversal use `review_revert` with the original commit and its history page.
3. In a writable client, after approval, call `commit_change` once with the review ID, base and `confirm=true`. The response identifies the saved commit and its source. If `newerHead` and `changesSinceSave` are present, the gateway verified your commit in the history and another client has since saved. Read the current model before proceeding. If a stale review prevented the save, read the new head and use `rebase_change` with the review ID and the new head as `onto` to review an independent edit again. Resolve competing edits explicitly. After an uncertain response inspect the server before doing anything else.
4. For a diagram, supply the base, owner and kind to `read_view` or `render_view`. Use a definition name for `kind="structure"` or `"overview"` and the package name for `kind="package"`. Inspect the PNG and symbol coordinates. Pass the current layout `version` and absolute moves to `review_layout`. For an overview, empty moves with `arrange="separate-overlaps"` propose a new arrangement. Inspect remaining label and line warnings. Only `save_layout` with the review ID, base, version and explicit confirmation appends a layout.

To compare a previous commit with the current one, call `compare_model` with the earlier commit as `from` and the current commit as `base`. It returns both source versions and the intervening edits in chronological order, even when two edits cancel each other out. Comparison, rebase and proposal review follow at most 16 verified pages of four changes each. A missing ancestor, inconsistent page or competing change prevents an automatic transfer. A short comparison preserves previously verified pages for the same head only when a repeated page matches exactly.

For a type impact check, use `find_type_usages` with the current `base` and an unqualified local `type`. The result lists direct part declarations and indirect enclosing parts once each in source order. The query stays within the configured import. It excludes attributes and other projects.

For an existing integer attribute, `review_change` with `kind="value"` also accepts `value={"expected":"8","delta":"-2"}`. Use a signed nonzero integer string. The current value must match and the result must be between 0 and 999999. Check the absolute old and new values in the review. The handoff carries the absolute change from 8 to 6, so rebasing cannot apply the adjustment twice.

To coordinate work, call `review_plan` from a review-only or writable client with one `base` and one to eight `edits` using the fields of `review_change` without individual bases. Each target must be distinct and each edit must work independently on that base. The gateway previews each separately without issuing approval tickets. The combined `previewText` is a local draft. Before choosing an edit, [check competing proposals](docs/flexo-model-changes.md#check-proposals-from-multiple-clients) against the current head with `check_proposals`. Pass one entry from `proposals` at a time to `review_proposal` against the latest head. Every save requires its own approval and commit. A [dedicated model review server](docs/flexo-model-changes.md#keep-model-proposals-and-decisions-across-restarts) can persist proposals and decisions for existing members across restarts. Earlier commits remain if a later review fails.

`compare_model` also returns `netChanges` grouped by declaration UUID in order of first edit. Each entry identifies the owner, declaration kind, participating commits and the initial and final states. An addition has a null initial state. A modified declaration has different endpoints. A restored declaration has matching endpoints with intervening edits. An inconsistent identity stops comparison. Before transferring a proposal for an existing declaration, the client checks its owner, name and UUID against the intervening edits.

To review another client's suggested edit, read the current commit and call `review_proposal` with that commit as `onto` and the received `proposal`. The client reconstructs one edit against the original version, checks intervening changes and verifies the target with the gateway. Inspect the new before and after text and `rebasedAcross` count. Before requesting a ticket for an existing target, a writable client checks its identity in a separate preview. A proposal carries no ticket or approval and does not prove who sent it. A writable client must obtain fresh approval before calling `commit_change` with its own review. For a selective undo, call `review_revert` on an eligible commit. To hand it to another client, pass just the returned `reversal` as `proposal` to `review_proposal`, with the current head as `onto`. The reference identifies the original change, element and review base. The receiving client locates both commits in up to 16 verified pages, checks the element and requests a fresh review of the inverse at the current head. If the same field changed again or the original commit is no longer verifiable, stop. A confirmed reversal appends a commit and preserves independent changes.

In `separate-overlaps` an obstructed preferred gap can be replaced by a shorter move that maintains at least 16 pixels of clearance. The gateway checks the saved layout sequence for gaps, malformed revisions and inconsistent model hashes before reading or appending. This reads all recorded versions in bounded batches. Keep the gateway's layout directory private and backed up. Losing the entire tail of a history can leave an apparently complete shorter sequence. Layouts are still stored on the gateway host separately from the semantic Flexo commits.

For a single overview parent and its direct children, request `review_layout` with `arrange="balance-tree"` and `moves=[]`. The preview keeps child order, centers the parent and spaces the row using measured node and label sizes. It requires the complete tree and a second measurement with no reported collisions. Compare `previousQuality` with `quality` and inspect the new PNG. These checks cover measured boxes and sampled paths. A human can still spot issues such as crossing lines. A failed or unsupported arrangement publishes nothing.

For a package overview, request `review_layout` with `arrange="align-package"` and `moves=[]`. The preview places members below their definitions and shared types below their uses. It supports acyclic layouts with at most 64 symbols and 48 fully measured edges. If checks fail, inspect `render_view` and adjust positions manually. A preview never saves positions on its own.

For a saved overview or package, call `compare_layout` with the model base, owner, kind, starting layout version (`from`) and current layout version (`version`). It returns each revision's changed symbols with their previous and new coordinates, even if a later move restored them. The layout store does not record authors.

To undo the moves in a single revision, call `review_layout_revert` with the same base, owner, kind and current version, and the selected `revision` instead of `from`. Choose revision 2 or later so there is a saved predecessor. Both tools check up to 64 transitions on one model commit. The preview restores up to 64 changed symbols and preserves later independent moves. If any target moved again or the result overlaps, the entire reversal stops. Inspect the new PNG and obtain separate approval for `save_layout`. Saving adds a revision. The receipt identifies your saved `version` and the most recent `latest` observed at readback. If `latest` is higher, read the new layout before continuing. If another client saved in the meantime, request a new reversal review.

To pass a layout suggestion between clients, send only the `layoutProposal` returned by a successful review. This is available for moves in saved overviews or packages, including rebased proposals. First saves, structure diagrams and reversals do not produce a transferable suggestion. Call `review_layout_proposal` with that object as `proposal` and the current layout version as `onto` in the receiving client. It matches the original positions to the same model and saved view, recreates the proposed moves, checks up to 64 intervening revisions and renders a new preview. The hashes check consistency with the stored view. Anyone can propose coordinates. Inspect the new PNG and obtain a fresh approval before saving. No approval or review ID is transferred.

When an overview review is stale, use `rebase_layout` with that review ID, the unchanged model base and the current layout version as `onto`. Inspect the combined PNG and obtain a fresh approval before saving. To exercise this with three processes and a local layout store, run `node scripts/check-flexo-mcp-layout-transfer.mjs`.

Run `node scripts/check-flexo-mcp-render.mjs` after building for a local rendering check. To exercise writes in the isolated lab, supply the gateway environment and run `node scripts/check-flexo-mcp.mjs --create-synthetic-project --enable-views`. Replace `--enable-views` with `--with-editor` to exercise a browser and MCP clients together, or with `--with-proposals` to check a handoff, five intervening commits, a conflict, a read-only comparison and a selective reversal across three processes. Each live exercise creates a disposable server project and real commits. It never needs a production model.

## Contributing

The default branch, `develop`, holds ongoing sandbox work. Feature PRs target `develop`; releases and hotfixes follow the [Git Flow workflow](docs/git-workflow.md). `main` requires a code-owner approval and passing CI.

Start with the [contribution guide](CONTRIBUTING.md), [architecture](docs/architecture/README.md) and the acceptance criteria in [next steps](docs/next-steps.md). Keep changes focused, preserve license/provenance notices and request approval before adding production dependencies. Use the [project repository](https://github.com/Open-MBEE/sysml_view_editor) for bugs and feature requests.

## Security

Report suspected vulnerabilities privately to repository maintainers following the [security policy](SECURITY.md). Keep credentials, personal workstation details and private models out of public reports and captures.

## License

Released under the [Apache License, Version 2.0](LICENSE). Reused engine sources, UI primitives, fonts and other assets retain their [copyright and provenance notices](NOTICE).
