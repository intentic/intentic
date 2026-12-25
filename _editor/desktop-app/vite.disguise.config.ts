import { join } from "node:path";
import { packageRoot, repoRoot } from "@intentic/constants/node";
import { defineConfig } from "vite";

// What keeps a site from knowing this computer again in Intentic Browser (src-tauri/src/browser/blocker/disguise.rs), beside
// the scripts of vite.looks.config.ts: it runs in the page's own world and in its workers, so it is a build of its own.
export default defineConfig({
    publicDir: false,
    build: {
        outDir: join(packageRoot(import.meta.url), `dist/page`),
        emptyOutDir: false,
        target: `chrome116`,
        lib: {
            entry: join(repoRoot(import.meta.url), `_devices/page-looks/src/disguise/page.ts`),
            formats: [`iife`],
            name: `intenticDisguisePage`,
            fileName: () => `disguise.js`,
        },
    },
});
