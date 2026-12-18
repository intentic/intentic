import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";

// Source-first alias map shared by vite.config.ts and bun.setup.ts so app and test resolution can't fork. Libs
// and first-party extensions resolve to true source, not an injected node_modules copy, so a lazily-loaded
// extension view and the app share one host.ts singleton; daemon-only packages are skipped.

// Resolves every alias path from the monorepo root rather than counting `../` segments by hand.
const fromRoot = (path: string): string => join(repoRoot(import.meta.url), path);

// Reads every entry point an extension publishes off its own package.json `exports` map, so a new entry doesn't
// need remembering here. Subpaths are emitted before barrels: a string alias also matches `<key>/…`, so a barrel
// would otherwise swallow a subpath and break the dev server in a way no typecheck catches.
const extensionEntries = readdirSync(fromRoot(`_extensions`), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .filter((entry) => existsSync(fromRoot(`_extensions/${entry.name}/src/index.ts`)))
    .flatMap((entry): [string, string, boolean][] => {
        const manifest = JSON.parse(readFileSync(fromRoot(`_extensions/${entry.name}/package.json`), `utf8`)) as {
            name: string;
            exports?: Record<string, { default?: string } | string>;
        };
        return Object.entries(manifest.exports ?? { ".": `./src/index.ts` }).map(([subpath, target]) => {
            const file = typeof target === `string` ? target : (target.default ?? `./src/index.ts`);
            const specifier = subpath === `.` ? manifest.name : `${manifest.name}/${subpath.replace(/^\.\//, ``)}`;
            return [specifier, fromRoot(`_extensions/${entry.name}/${file.replace(/^\.\//, ``)}`), subpath === `.`];
        });
    });

const extensionAliases = Object.fromEntries([
    ...extensionEntries.filter(([, , isBarrel]) => !isBarrel).map(([specifier, file]) => [specifier, file] as const),
    ...extensionEntries.filter(([, , isBarrel]) => isBarrel).map(([specifier, file]) => [specifier, file] as const),
]);

// Every subpath @intentic/base publishes, at the source file its `@intentic/src` condition names. Through its `dist`,
// a workspace that keeps an older build (CI's does, and the local face's job builds no lib first) serves a module
// missing whatever the source exported since, and the build fails on a missing export.
const baseEntries = Object.entries(
    (
        JSON.parse(readFileSync(fromRoot(`_tools/base/package.json`), `utf8`)) as {
            exports: Record<string, { import: { "@intentic/src": string } }>;
        }
    ).exports,
).map(([subpath, target]) => [`@intentic/base/${subpath.replace(/^\.\//, ``)}`, fromRoot(`_tools/base/${target.import[`@intentic/src`].replace(/^\.\//, ``)}`)] as const);

// Every module of the wire contract at the subpath its `./*` export gives it, longest first and ahead of the hand-named
// subpaths and the barrel below, since a string alias also matches `<key>/…`.
const contractModuleEntries = readdirSync(fromRoot(`_shared/sandbox-contract/src`), { recursive: true, encoding: `utf8` })
    .map((path) => path.replaceAll(`\\`, `/`))
    .filter((path) => path.endsWith(`.ts`) && !path.endsWith(`.test.ts`) && !path.endsWith(`.d.ts`) && path !== `index.ts`)
    .map((path) => path.slice(0, -`.ts`.length))
    .toSorted()
    .toReversed()
    .map((id) => [`@intentic/sandbox-contract/${id}`, fromRoot(`_shared/sandbox-contract/src/${id}.ts`)] as const);

// A folder of the contract published as one subpath (its `index.ts`, as `./app-routes` is): after its own modules, which
// its key would otherwise swallow. The app's addresses, which the route table and every link are built from; an
// account's allowance groups and windows, built, walked and converted from the flat readings filed before them.
const contractFolderEntries = [
    [`@intentic/sandbox-contract/app-routes`, fromRoot(`_shared/sandbox-contract/src/app-routes/index.ts`)],
    [`@intentic/sandbox-contract/models/allowances`, fromRoot(`_shared/sandbox-contract/src/models/allowances/index.ts`)],
] as const;

// The kit's entry points the app reaches by source; listed here rather than among the hand-named ones below.
const uiEntries = [[`@intentic/ui/reload-reason`, fromRoot(`_editor/ui/src/lib/reloadReason.ts`)] as const];

// Platform subpaths precede their barrel for the same reason as extension entries above.
// SAFETY: this repository-owned manifest declares each entry's source condition in its exports map.
const apiEntries = Object.entries(
    (JSON.parse(readFileSync(fromRoot(`_shared/api-contract/package.json`), `utf8`)) as {
        exports: Record<string, { import: { "@intentic/src": string } }>;
    }).exports,
).sort(([left], [right]) => right.length - left.length).map(([subpath, target]) => [
    subpath === `.` ? `@intentic/api-contract` : `@intentic/api-contract/${subpath.slice(2)}`,
    fromRoot(`_shared/api-contract/${target.import[`@intentic/src`].replace(/^\.\//, ``)}`),
] as const);

export const sourceAliases = (): Record<string, string> => ({
    ...Object.fromEntries([...baseEntries, ...contractModuleEntries, ...contractFolderEntries, ...uiEntries, ...apiEntries]),
    // Alias order matters: a string alias also matches `<key>/…`, so a subpath must precede its own barrel, and a
    // prefix-sharing pair (`markdown-document` before `markdown`) must keep that order too, or the import resolves
    // into a directory and fails with ENOTDIR.
    "@intentic/ui/markdown-document": fromRoot("_editor/ui/src/components/markdown/markdownDocument.ts"),
    "@intentic/ui/markdown": fromRoot("_editor/ui/src/markdown/index.ts"),
    // `@intentic/ui/icon` and `@intentic/ui/dag`: the two components the shared transcript page needs without the rest
    // of the barrel. The DAG layout is plain TypeScript with its own unit tests, which must not boot the component
    // graph to reach it.
    "@intentic/ui/icon": fromRoot("_editor/ui/src/components/primitives/Icon.vue"),
    "@intentic/ui/glyph": fromRoot("_editor/ui/src/icons/glyph.ts"),
    // Icon is registered globally by installUi, so component tests need a stand-in for it; one shared fixture here
    // instead of one per suite.
    "@intentic/ui/testing": fromRoot("_editor/ui/src/testing.ts"),
    "@intentic/ui/markdown-view": fromRoot("_editor/ui/src/components/markdown/Markdown.vue"),
    // The parts loop alone, so a test that stubs the barrel can still hand a surface the real one.
    "@intentic/ui/markdown-parts": fromRoot("_editor/ui/src/components/markdown/MarkdownParts.vue"),
    "@intentic/ui/dag": fromRoot("_editor/ui/src/components/charts/dagLayout.ts"),
    // Pure path-splitting helper used by unit-tested modules (fileType.ts, explorerPaste.ts) that must not boot the
    // component graph to reach it.
    "@intentic/ui/path": fromRoot("_editor/ui/src/lib/path.ts"),
    // Plain map of dynamic-import thunks; fileType.ts type-checks its extension-to-language mapping against this
    // without loading shiki/core itself.
    "@intentic/code-read/langs": fromRoot("_tools/code-read/src/langs.ts"),
    // The code-reading walk (comment strip, code-only counts) shared with the daemon so a row's numbers and the pane's
    // diff cannot disagree; no Vue in it.
    "@intentic/code-read": fromRoot("_tools/code-read/src/index.ts"),
    // The syntax highlighter; the review analyzer runs inside a worker, where the UI barrel's Vue components and
    // browser composables are invalid.
    "@intentic/ui/highlighter": fromRoot("_editor/ui/src/composables/useHighlighter.ts"),
    // Chart palette's slot-to-colour lookup, called by pure usage/savings projections; through the barrel it would
    // boot Picker.vue and want a DOM.
    "@intentic/ui/series": fromRoot("_editor/ui/src/components/charts/seriesAccent.ts"),
    // Failure shape, severity order and duplicate-collapsing as plain data, used by non-rendering composables and
    // their tests; <Notice>/<NoticeStack> still come from the barrel.
    "@intentic/ui/notice": fromRoot("_editor/ui/src/components/feedback/notice.ts"),
    // The tone vocabulary and the class recipes, DOM-free, for a pure module that builds a class table (a status's
    // pill, a stance's chip) and is read by a unit test in the node environment.
    "@intentic/ui/tone": fromRoot("_editor/ui/src/lib/tone.ts"),
    "@intentic/ui/recipes": fromRoot("_editor/ui/src/lib/ui.ts"),
    "@intentic/ui/button": fromRoot("_editor/ui/src/components/primitives/button.ts"),
    // The count chip's tone plate and its 99+ cap, read by viewBadge.ts, which registry.test.ts imports in the node
    // environment; through the barrel that would boot useTheme and touch `document` at import.
    "@intentic/ui/count-badge": fromRoot("_editor/ui/src/components/feedback/countBadge.ts"),
    // The 1h/24h/7d/All window vocabulary, pure arithmetic over a timestamp used by feed projections and their unit
    // tests.
    "@intentic/ui/time": fromRoot("_editor/ui/src/lib/timeWindow.ts"),
    // Where a key or press landed (a field being typed in, a floating surface), read by the keybinding context and the
    // desktop link policy, which loads with nothing booted.
    "@intentic/ui/event-target": fromRoot("_editor/ui/src/lib/input/eventTarget.ts"),
    "@intentic/ui/keys": fromRoot("_editor/ui/src/lib/input/keys.ts"),
    // Days, clocks, dates, bytes and tokens for pure projections (history day labels, the send-later grid), tested DOM-free.
    "@intentic/ui/clock": fromRoot("_editor/ui/src/lib/clock.ts"),
    "@intentic/ui/format": fromRoot("_editor/ui/src/lib/format.ts"),
    // Edit scripts and word segments, pure, under the prose and table diffs and the viewers' redline; their unit tests
    // run without a DOM.
    "@intentic/ui/diff": fromRoot("_editor/ui/src/lib/textDiff.ts"),
    // Busy-flag and wall-clock composables, plain state over Vue reactivity, reached by node-tested composables that
    // must not boot the component graph (its theme reader touches `document` at module scope).
    "@intentic/ui/async": fromRoot("_editor/ui/src/lib/async.ts"),
    // The one door to browser storage (safe reads and writes, the device / account / sandbox scopes), read by plain
    // modules that load before anything is mounted. Without its own line here the bare `@intentic/ui` alias below
    // takes the import and the build cannot resolve it.
    "@intentic/ui/storage": fromRoot("_editor/ui/src/lib/browserStorage.ts"),
    // The clipboard write and its "Copied" flag, for composables and their tests that must not boot the component graph.
    "@intentic/ui/clipboard": fromRoot("_editor/ui/src/lib/clipboard.ts"),
    // Gate deciding whether a wait indicator is shown; its test drives fake timers over plain reactivity and must not
    // boot the component graph to ask a question about a clock.
    "@intentic/ui/loading-reveal": fromRoot("_editor/ui/src/composables/loadingReveal.ts"),
    // The remembered loading shapes (taking one, and the scoped store) without the components that draw them, for the
    // persistence the app installs at boot and for tests that measure a DOM without booting the component graph.
    "@intentic/ui/skeleton-imprint": fromRoot("_editor/ui/src/lib/skeleton/skeletonImprint.ts"),
    "@intentic/ui/skeleton-store": fromRoot("_editor/ui/src/lib/skeleton/skeletonStore.ts"),
    // The rename state machine alone, for the four surfaces that draw their own field (a dragging card, a tab strip,
    // a tree node) and so cannot use <InlineRename> itself; off the barrel because a tree row must not boot mermaid
    // to know that Escape cancels.
    "@intentic/ui/inline-rename": fromRoot("_editor/ui/src/composables/inlineRename.ts"),
    // The one stale-chunk recovery every lazy import goes through, reached by plain modules (the router, Monaco's
    // loader, the viewer registry) whose tests must not boot the component graph.
    "@intentic/ui/chunk": fromRoot("_editor/ui/src/lib/loadChunk.ts"),
    // A call a dedicated worker answers, or the page when it cannot; its worker half runs where the barrel's Vue
    // components and `document` do not exist.
    "@intentic/ui/worker-call": fromRoot("_editor/ui/src/lib/workerCall.ts"),
    // Press-state machine (a clock and two booleans) shared by <Button> and the `v-action` directive, so the app has
    // one answer for how a press feels.
    "@intentic/ui/press": fromRoot("_editor/ui/src/lib/pressLock.ts"),
    // Icon name vocabulary, not the <Icon> component; tests that check an extension's icon names against real glyphs
    // read this as JSON, no DOM.
    "@intentic/ui/icons": fromRoot("_editor/ui/src/icons/iconSets.ts"),
    // Contrast arithmetic checking whether brand hexes clear the separation bar in both color schemes; tested without
    // a DOM or <BrandMark>.
    "@intentic/ui/brand-color": fromRoot("_editor/ui/src/lib/brandColor.ts"),
    // Gate deciding what an extension's own artwork may paint into a registry row; tested without a DOM, network, or
    // <BrandMark>.
    "@intentic/ui/brand-mark": fromRoot("_editor/ui/src/components/brand/brandMark.ts"),
    // The translator, the catalog registry and the language switch. Before `@intentic/ui/locales`, which it
    // re-exports, and off the barrel because main.ts awaits it before anything is created.
    "@intentic/ui/i18n": fromRoot("_editor/ui/src/i18n/index.ts"),
    // The shipped-language table and the negotiation rule, with no vue-i18n behind them: index.html's pre-paint
    // script re-implements this in ES5, and the test that holds the two together must be able to read it alone.
    "@intentic/ui/locales": fromRoot("_editor/ui/src/i18n/locales.ts"),
    // Preference primitive (Vue state plus localStorage) used by every `ui-*` key in web/composables; through the
    // barrel, reading one would cost loading mermaid.
    "@intentic/ui/preference": fromRoot("_editor/ui/src/composables/preference.ts"),
    // Base text-size knob that column widths, editor font sizes and the terminal grid convert against; loaded on every
    // boot, so it must not drag in Picker.vue via the barrel.
    "@intentic/ui/text-size": fromRoot("_editor/ui/src/composables/useTextSize.ts"),
    // Scheme-and-accent singleton answering a two-attribute question on <html>; through the barrel that question would
    // also cost mermaid, shiki and vue-flow.
    "@intentic/ui/theme": fromRoot("_editor/ui/src/composables/useTheme.ts"),
    // THE MOTION MODULE: whether the interface moves (the Appearance setting and its OS fallback, installed on every
    // boot beside the theme), how fast a looping glyph may turn, and the moves played from script (folds, slides, row
    // reveals). Read by the thinking rosette and the board's folds, which must not boot the component graph to ask.
    "@intentic/ui/motion": fromRoot("_editor/ui/src/motion/index.ts"),
    // A device agent's panel and what a machine is (its OS mark, its engine's size), built from a device registry here and
    // from a machine's own reading in the desktop app, tested without rendering anything. Before `device`, a shared prefix.
    "@intentic/ui/device-agent": fromRoot("_editor/ui/src/components/sandbox/deviceAgent.ts"),
    "@intentic/ui/device-machine": fromRoot("_editor/ui/src/components/sandbox/deviceMachine.ts"),
    // Folds a machine's flat folder/port lists into one block per sandbox; drawn by <DeviceDetail>, and reasoned over
    // by deviceFacts.ts without rendering anything.
    "@intentic/ui/device": fromRoot("_editor/ui/src/components/sandbox/deviceDetail.ts"),
    // What a sandbox's resource share means (where the Resources form starts, what changed on Apply); its arithmetic
    // is unit-tested without booting the component graph.
    "@intentic/ui/sandbox-resources": fromRoot("_editor/ui/src/components/sandbox/sandboxResources.ts"),
    // Guard against a stylesheet being replaced by a no-op write; installed on Vite's own dev-style nodes before the
    // app mounts, so it must stay import-light.
    "@intentic/ui/style-stability": fromRoot("_editor/ui/src/lib/styleStability.ts"),
    // A file's format from its name, read by pure modules (the home's ordering, chat's peeks) without the component graph.
    "@intentic/ui/file-format": fromRoot("_editor/ui/src/lib/fileFormat.ts"),
    "@intentic/ui": fromRoot("_editor/ui/src/index.ts"),
    // This one must resolve to source, not as a convenience: `@intentic/extension-ui`'s published dist/index.js is the
    // host bridge that hands back `globalThis.__intenticHost.modules[...]`, the object this app fills by importing the
    // kit. Resolving to the published artifact would make the app ask itself for components it hasn't provided yet.
    "@intentic/extension-ui/names": fromRoot("_shared/extension-ui/names.mjs"),
    "@intentic/extension-ui/format": fromRoot("_shared/extension-ui/src/format.ts"),
    "@intentic/extension-ui/tone": fromRoot("_shared/extension-ui/src/tone.ts"),
    "@intentic/extension-ui/i18n": fromRoot("_shared/extension-ui/src/i18n.ts"),
    "@intentic/extension-ui/diff": fromRoot("_shared/extension-ui/src/diff.ts"),
    "@intentic/extension-ui/worker": fromRoot("_shared/extension-ui/src/worker.ts"),
    "@intentic/extension-ui": fromRoot("_shared/extension-ui/src/index.ts"),
    // The "+" grid's card/category data; omitted from this map, the app would silently resolve a stale `dist` instead
    // of failing to build.
    "@intentic/capability-catalog": fromRoot("_shared/capability-catalog/src/index.ts"),
    // Dependency-free session-name leaf shared by daemon, app and extensions; off the barrel so a test wanting just
    // this doesn't resolve the whole wire contract.
    "@intentic/sandbox-contract/session-names": fromRoot("_shared/sandbox-contract/src/ids/session-names.ts"),
    // The frozen chore book the extension wire still records until extension API 3.0.0 (the maintenance extension owns
    // its own copy since 2026-11-26); nothing in the app imports it, and only the surface guard loads it now.
    "@intentic/sandbox-contract/chores": fromRoot("_shared/sandbox-contract/src/chores/index.ts"),
    // Folds a turn's frames into the rows every reader draws; the daemon runs it, the chat applies its patches. Off
    // the barrel since it derives from wire types alone.
    "@intentic/sandbox-contract/transcript-fold": fromRoot("_shared/sandbox-contract/src/text/transcript-fold.ts"),
    // Derives a batch run's ids and manifest paths, shared by acceptance, documentation and maintenance so they can't
    // disagree on where a run lives.
    "@intentic/sandbox-contract/batch-runs": fromRoot("_shared/sandbox-contract/src/policy/batch-runs.ts"),
    // The per-platform message limits the approvals extension counts a draft against.
    "@intentic/sandbox-contract/message-limits": fromRoot("_shared/sandbox-contract/src/policy/message-limits.ts"),
    // Zone names, UTC day buckets and the cron-zone pair. Off the barrel because the modules that need it are pure
    // projections (the usage window's day arithmetic, the automations clock) whose unit tests run without a DOM, and
    // because the app's very first sandbox call — offering this browser's zone — must not wait on the whole contract.
    "@intentic/sandbox-contract/time": fromRoot("_shared/sandbox-contract/src/time/zone.ts"),
    // What a browser sees of netd and the edge outside oRPC: the terminal's path and messages, the WebTransport
    // session's path, the transports an edge declares. Off the barrel so the terminal's unit tests need none of the rest.
    "@intentic/sandbox-contract/browser-wire": fromRoot("_shared/sandbox-contract/src/netd/browser-wire.ts"),
    // The stored-document conversion vocabulary, imported by extension-api's background.ts so an extension can declare
    // its own documents' history; off the barrel like every other subpath, or the barrel alias swallows it.
    "@intentic/sandbox-contract/documents": fromRoot("_shared/sandbox-contract/src/documents/index.ts"),
    "@intentic/sandbox-contract": fromRoot("_shared/sandbox-contract/src/index.ts"),
    // Extension-registry file format, imported by the wire contract's schemas.ts; without this alias the dev server
    // resolves to a `dist/` that may not exist yet.
    "@intentic/registry": fromRoot("_shared/registry/src/index.ts"),
    // What an extension declares, imported by the extension views and by the registry above. Through its `dist`, a
    // workspace that keeps an older build (CI's does, and the local face's job builds no lib first) serves a module
    // missing whatever the source exported since.
    "@intentic/extension-manifest": fromRoot("_shared/extension-manifest/src/index.ts"),
    // Which dependency manager a dropped project needs, read by the upload queue before anything is sent. A `dist`
    // that was never built fails Vite's dependency scan, and the dev server then reloads the page it is serving.
    "@intentic/workspace-setup": fromRoot("_shared/workspace-setup/src/index.ts"),
    "@intentic/extension-api": fromRoot("_shared/extension-api/src/index.ts"),
    ...extensionAliases,
});
