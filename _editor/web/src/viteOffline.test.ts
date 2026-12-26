import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { type BundleChunk, offlineFiles, OFFLINE_VIEWS, PRECACHE_MARKER, warmOfflineFiles, withPrecache } from "../vite.offline";

// What the build tells public/sw.js to fetch when it installs (vite.offline.ts): the shell, the stylesheet, the entry and
// the outage path's views with what they import statically; and what it warms later, once the app is idle.

const ROOT = `/repo/_editor/web`;
const chunk = (fileName: string, module: string, imports: string[] = [], isEntry = false): BundleChunk => ({
    fileName: `assets/${fileName}`,
    isEntry,
    imports: imports.map((name) => `assets/${name}`),
    moduleIds: [module.startsWith(`/`) ? module : `${ROOT}/src/${module}`],
});

const BUNDLE: BundleChunk[] = [
    chunk(`index-e1.js`, `main.ts`, [`vue-v1.js`], true),
    chunk(`vue-v1.js`, `/repo/node_modules/vue/index.js`),
    chunk(`PlatformUnavailable-p1.js`, `features/setup/PlatformUnavailable.vue?vue&type=script&setup=true&lang.ts`, [
        `DirectSandboxes-d1.js`,
        `vue-v1.js`,
    ]),
    chunk(`DirectSandboxes-d1.js`, `features/sandbox/recovery/DirectSandboxes.vue`),
    chunk(`WorkspaceShell-w1.js`, `shell/WorkspaceShell.vue`, [`vue-v1.js`]),
    // Ends as a wanted view does, and is not it.
    chunk(`Lookalike-x1.js`, `other/shell/MyWorkspaceShell.vue`),
    chunk(`Settings-s1.js`, `features/settings/SettingsHub.vue`, [`Heavy-h1.js`]),
    chunk(`Heavy-h1.js`, `/repo/node_modules/heavy/index.js`),
    chunk(`ActivityView-a1.js`, `/repo/_extensions/activity/src/ActivityView.vue`),
    // Left out of the warm-up: languages, the design kit, the desktop app's own views, and vendor chunks loaded lazily.
    chunk(`pl-p1.js`, `app/i18n/locales/pl.json`),
    chunk(`ext-pl-p2.js`, `/repo/_extensions/activity/src/locales/pl.json`),
    chunk(`DesignKit-k1.js`, `features/settings/DesignKit.vue`),
    chunk(`LocalFiles-l1.js`, `local/LocalFiles.vue`),
    chunk(`monaco-m1.js`, `/repo/node_modules/monaco-editor-core/index.js`),
];

it(`installs the outage path with its static imports, and warms the other views with theirs`, () => {
    const critical = offlineFiles(BUNDLE, [`assets/index-c1.css`], [`src/features/setup/PlatformUnavailable.vue`, `src/shell/WorkspaceShell.vue`]);
    expect(critical).toEqual([
        `/`,
        `/assets/js/env.js`,
        `/assets/index-c1.css`,
        `/assets/DirectSandboxes-d1.js`,
        `/assets/PlatformUnavailable-p1.js`,
        `/assets/WorkspaceShell-w1.js`,
        `/assets/index-e1.js`,
        `/assets/vue-v1.js`,
    ]);
    expect(warmOfflineFiles(BUNDLE, critical)).toEqual([`/assets/ActivityView-a1.js`, `/assets/Heavy-h1.js`, `/assets/Settings-s1.js`]);
});

// A view moved without its line here is silently missing offline.
it(`names views that exist in this package`, () => {
    expect(OFFLINE_VIEWS.filter((view) => !existsSync(resolve(import.meta.dirname, `..`, view)))).toEqual([]);
});

it(`refuses a worker without the marker, or with two`, () => {
    const manifest = { build: `1`, urls: [] };
    expect(() => withPrecache(`const PRECACHE = null;`, manifest)).toThrow(`exactly once (found 0)`);
    expect(() => withPrecache(`${PRECACHE_MARKER}${PRECACHE_MARKER}`, manifest)).toThrow(`exactly once (found 2)`);
});
