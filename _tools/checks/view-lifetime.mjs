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
// unmount hook it fires from.
import { contractMethods } from "./lib/contract-methods.mjs";
import { CHECK, HAZARDS, viewLifetimeSites } from "./lib/lifetime-writes.mjs";
import { parsers, unparsed } from "./lib/parsers.mjs";
import { TEST_FILE } from "./lib/repo.mjs";
import { perTree } from "./lib/tree.mjs";

// Where views live: the web editor's features and shell, the kit, and every extension's source.
const VIEW_CODE =
    /^(?:_editor\/web\/src\/(?:features|shell)|_editor\/ui\/src|_extensions\/[^/]+\/src)\/(?:.*\/)?(?:[^/]+\.vue|use[A-Z0-9][^/]*\.ts)$/;


const methodsOf = perTree((tree) => {
    const methods = contractMethods(parsers().ts, tree);
    if (![...methods.values()].some((method) => method !== `GET`)) {
        throw new Error(`${CHECK}: no procedure read from _shared/sandbox-contract/src/index.ts and its contracts, so there is nothing to tell a write by`);
    }
    return methods;
});

export const rules = [
    {
        id: CHECK,
        subjects: (path) => VIEW_CODE.test(path) && !TEST_FILE.test(path) && !path.endsWith(`.d.ts`),
        // lib/lifetime-writes.mjs reads the comment itself: one above a watch or an unmount hook excuses what fires from it.
        allow: false,
        crossFile: true,
        standing: true,
        find: (text, path, { tree }) =>
            parsers() === undefined ? [] : viewLifetimeSites(parsers(), text, path, methodsOf(tree)).map(({ line, hazard, what }) => ({ line, why: `${what}, ${HAZARDS[hazard]}` })),
        partial: unparsed,
        heading: `a server write, or an emit handing a result up, tied to a view's lifetime: after an await, from a watch or on unmount, the view closing loses it or a second press repeats it. Hand the work to the operations ledger (workbench/operations/operations.ts: startOperation or useOperation's run, whose task makes the writes and whose end does what the emit did), fire a promised step from a runner that lives as long as the session (shell/WorkspaceRuntime.vue), save as-typed edits through workbench/autosave/autosave.ts, or say at the site why it must stay with \`// allow(${CHECK}): <reason>\``,
    },
];
