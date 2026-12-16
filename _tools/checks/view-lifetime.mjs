#!/usr/bin/env node
// WORK A PERSON STARTS OUTLIVES THE VIEW THAT STARTED IT (_editor/web/README.md). A component, or a composable it calls
// while it sets up, never calls the server after an `await`, inside a `watch`, or on unmount: closing the view, switching
// a tab or reloading then loses the action or lets it run twice. After an `await` the view may already be gone, and Vue
// drops an unmounted component's `emit` without a word; a `watch` stops when the view closes, so the step it promised
// never happens; an unmount hook runs as the view goes, with nobody left to hear how it ended. The work belongs to the
// operations ledger (`workbench/operations/operations.ts`), to a runner that lives as long as the session
// (`shell/WorkspaceRuntime.vue` starts them), or to `workbench/autosave/autosave.ts`. What counts as a server write, and
// how each shape is read, is lib/lifetime-writes.mjs's to say.
//
// Read: every `<script setup>` and every `use*.ts` composable under the web editor's features and shell, the kit, and
// the extensions. The TypeScript compiler reads them, so this needs node_modules: before an install it reads nothing and
// says so. A site that must stay says why with `// allow(view-lifetime): <reason>`, at the site or above the watch or
// unmount hook it fires from. Each file's standing count, from when this check landed, is held in
// baselines/view-lifetime.json and may only shrink.
//
// `--allow <file>[,<file>…] --reason "<why>"` records a file at what it holds now (lib/ratchet.mjs `allowOne`), from any
// checkout, so the entry rides the change that needs it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ADOPTING, allowOne, ratchet } from "./lib/ratchet.mjs";
import { cannotMeasure, finish } from "./lib/report.mjs";
import { installedModule, packages, root, subjectFiles, TEST_FILE } from "./lib/repo.mjs";
import { contractMethods } from "./lib/contract-methods.mjs";
import { CHECK, HAZARDS, viewLifetimeSites } from "./lib/lifetime-writes.mjs";

// Where views live: the web editor's features and shell, the kit, and every extension's source.
const VIEW_ROOTS = [`_editor/web/src/features`, `_editor/web/src/shell`, `_editor/ui/src`, `_extensions`];
const VIEW_CODE =
    /^(?:_editor\/web\/src\/(?:features|shell)|_editor\/ui\/src|_extensions\/[^/]+\/src)\/(?:.*\/)?(?:[^/]+\.vue|use[A-Z0-9][^/]*\.ts)$/;

const subjects = subjectFiles(...VIEW_ROOTS).filter((path) => VIEW_CODE.test(path) && !TEST_FILE.test(path) && !path.endsWith(`.d.ts`));

// The SFC parser for the `<script setup>`, the TypeScript one for what it says: both from the package that builds views.
const vueHost = packages.find(({ pkg }) => pkg.dependencies?.vue !== undefined || pkg.devDependencies?.vue !== undefined);
const parsers = (() => {
    if (subjects.length === 0 || vueHost === undefined) {
        return undefined;
    }
    const sfc = installedModule(vueHost.dir, `vue/compiler-sfc`);
    const ts = installedModule(vueHost.dir, `typescript`);
    return sfc === undefined || ts === undefined ? undefined : { sfc, ts };
})();

if (parsers === undefined) {
    // Unread, so the baseline is not consulted: an empty count would read as every entry beaten.
    console.log(
        subjects.length === 0
            ? `view lifetime: no component or composable to read`
            : `view lifetime: ${subjects.length} components and composables not read (vue/compiler-sfc and typescript need node_modules, and this ran before the install)`,
    );
    process.exit(0);
}

const methods = contractMethods(parsers.ts, root);
if (![...methods.values()].some((method) => method !== `GET`)) {
    cannotMeasure(`${CHECK}: no procedure read from _shared/sandbox-contract/src/index.ts and its contracts, so there is nothing to tell a write by`);
}

const found = new Map();
const sites = new Map();
for (const path of subjects) {
    const here = viewLifetimeSites(parsers, readFileSync(join(root, path), `utf8`), path, methods);
    if (here.length > 0) {
        found.set(path, here.length);
        sites.set(path, here);
    }
}

const allowAt = process.argv.indexOf(`--allow`);
if (allowAt !== -1) {
    const keys = (process.argv[allowAt + 1] ?? ``).split(`,`).filter((key) => key !== `` && !key.startsWith(`--`));
    if (keys.length === 0) {
        console.error(`${CHECK}: --allow needs the file to record, e.g. --allow ${[...found.keys()][0] ?? `_editor/web/src/features/x/Y.vue`}`);
        process.exit(2);
    }
    const none = keys.filter((key) => !found.has(key));
    if (none.length > 0) {
        console.error(`${CHECK}: ${none.join(`, `)} hold(s) no server write tied to a view's lifetime, so there is nothing to record`);
        process.exit(2);
    }
    for (const key of keys) {
        allowOne(CHECK, CHECK, key, found.get(key));
    }
    console.log(
        `${CHECK}: recorded ${keys.length} file(s) with its reason. The entry rides the change that needs it, and a change that shrinks one lowers it again (--tighten)`,
    );
    process.exit(0);
}

const { grown, baseline } = ratchet(CHECK, CHECK, found);
if (ADOPTING) {
    process.exit(0);
}
const problems = grown.flatMap(({ key, count, allowed }) => [
    ...sites.get(key).map(({ line, hazard, what }) => `${key}:${line}  ${what}, ${HAZARDS[hazard]}`),
    `${key}: ${count} server write(s) tied to the view's lifetime, the baseline allows ${allowed}`,
]);
const standing = [...found.keys()].filter((key) => Object.hasOwn(baseline, key)).length;

finish(
    [
        [
            `a server write, or an emit handing a result up, tied to a view's lifetime: after an await, from a watch or on unmount, the view closing loses it or a second press repeats it. Hand the work to the operations ledger (workbench/operations/operations.ts: startOperation or useOperation's run, whose task makes the writes and whose end does what the emit did), fire a promised step from a runner that lives as long as the session (shell/WorkspaceRuntime.vue), save as-typed edits through workbench/autosave/autosave.ts, or say at the site why it must stay with \`// allow(${CHECK}): <reason>\``,
            problems,
        ],
    ],
    [
        `${subjects.length} components and composables read: no new server write after an await, in a watch or on unmount (${standing} files standing, held by baselines/${CHECK}.json)`,
    ],
);
