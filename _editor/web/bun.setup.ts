import { plugin } from "bun";
import { registerCatalog } from "@intentic/ui/i18n";
import { appCatalog } from "./src/app/i18n";
import { sourceAliases } from "./source-aliases.js";

// Preloaded before every suite in this package, after @intentic/testing/dom (bunfig.toml lists that first: the
// catalog import above loads vue, whose runtime-dom binds `document` as its CJS graph links, before this file's body):
// the app's boot line, the globals it reads at import, and the Vite import forms bun has no loader for.

// A component test mounts without the app's boot, and a component whose catalog nobody registered draws its keys —
// so every assertion about what is on screen would read `chat.composer.send`. This is the one line of the boot a test
// needs: `en` is compiled in, so it merges in this tick and fetches nothing.
void registerCatalog(appCatalog);

// WHAT THE APP REGISTERS AT BOOT AND A TEST'S BARE `createApp` DOES NOT: installUi's v-tooltip, v-longpress, v-action,
// v-middleclick and <Icon>, installI18n's <i18n-t>, the router's <RouterLink> and <RouterView>. Vue warns on every
// render of every component using one, and prints the component trace with its props for bun's console to inspect in
// full. On one CI run that was 7,636 warnings and about 360,000 of the job's 375,000 log lines, chatTabs*.test.ts alone
// some 300,000, formatting reactive objects no test reads (run 37694488316, 2026-10-07). They say nothing about the code
// under test, since the app does register these, so they are dropped here by exact name. Every other Vue warning still
// prints, an unknown component's included.
const APP_GLOBALS =
    /^\[Vue warn\]: Failed to resolve (?:directive: (?:tooltip|longpress|action|middleclick)|component: (?:Icon|i18n-t|RouterLink|RouterView))(?:\s|$)/u;
const warn = console.warn.bind(console);
console.warn = (...args: unknown[]): void => {
    if (typeof args[0] === `string` && APP_GLOBALS.test(args[0])) {
        return;
    }
    warn(...args);
};

// Vite's compile-time env, as the runtime reads it here: `import.meta.env` is `process.env` under bun.
process.env[`BASE_URL`] ??= `/`;
process.env[`DEV`] ??= `true`;
process.env[`MODE`] ??= `test`;

// Globals jsdom omits that the app reads at import time, before any test hook runs: `matchMedia` (@intentic/ui device
// detection; matches:false keeps the desktop form factor), `ResizeObserver` (AnchoredOverlay, a no-op here). Set with
// `??=` so a suite can override.
globalThis.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
})) as unknown as typeof globalThis.matchMedia;

globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
} as unknown as typeof globalThis.ResizeObserver;

// jsdom omits scrollIntoView; calling it async throws an unhandled rejection that fails the run though every assertion
// passed. A no-op is honest: nothing under jsdom can observe scroll position anyway.
Element.prototype.scrollIntoView ??= (): void => {};

// `window.env` (environment.ts) throws without deploy config.
window.env ??= {
    production: false,
    api: { url: `http://localhost` },
    auth: { googleClientId: `` },
    analytics: { posthogKey: ``, posthogHost: `` },
    afterSignOut: ``,
};

// Source-first aliases shared with vite.config.ts, so app and test resolution cannot fork: a subpath alias wins over
// its own barrel, and a bare key also covers `<key>/…` as Vite's string aliases do.
const aliases = Object.entries(sourceAliases());
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|vue)$/u;

// Vite-only import forms: a `?worker` import yields a Worker constructor, a stylesheet yields nothing a test can read, and
// main.ts's dev stylesheet module (vite.shared.ts) installs nothing, as in a production build.
const WORKER_STUB = `export default class WorkerStub { postMessage() {} terminate() {} addEventListener() {} removeEventListener() {} }`;
const DEV_STYLES_STUB = `export const installDevStyles = () => {};`;

plugin({
    name: `web-test-resolution`,
    setup(build) {
        build.onResolve({ filter: /^@intentic\// }, ({ path }) => {
            // `<key>/…` only below a folder: a barrel file has no subpaths, so `…/ingress/share-schemas` is left to the
            // next resolver (share-viewer's own alias) rather than read as `ingress/index.ts/share-schemas`, which Bun
            // 1.5 asks this plugin about first.
            const hit = aliases.find(([key, target]) => path === key || (path.startsWith(`${key}/`) && !SOURCE_FILE.test(target)));
            return hit === undefined ? undefined : { path: hit[1] + path.slice(hit[0].length) };
        });
        build.onResolve({ filter: /\?worker$/ }, ({ path }) => ({ path, namespace: `worker-stub` }));
        build.onLoad({ filter: /.*/, namespace: `worker-stub` }, () => ({ contents: WORKER_STUB, loader: `js` }));
        // Bun reads `virtual:` as the module's namespace, not part of its path.
        build.onLoad({ filter: /^intentic-dev-styles$/, namespace: `virtual` }, () => ({ contents: DEV_STYLES_STUB, loader: `js` }));
        build.onLoad({ filter: /\.css$/ }, () => ({ contents: ``, loader: `js` }));
    },
});
