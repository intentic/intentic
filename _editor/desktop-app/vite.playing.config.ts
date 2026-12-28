import { join } from "node:path";
import { packageRoot, repoRoot } from "@intentic/constants/node";
import { defineConfig } from "vite";

// What says to Intentic Browser what plays in a page (src-tauri/src/browser/engine/playing.rs), beside the scripts of
// vite.looks.config.ts: it runs in the sandboxes' own pages too, which none of those do, so it is a build of its own.
export default defineConfig({
    publicDir: false,
    build: {
        outDir: join(packageRoot(import.meta.url), `dist/page`),
        emptyOutDir: false,
        target: `chrome116`,
        lib: {
            entry: join(repoRoot(import.meta.url), `_devices/page-looks/src/playing/page.ts`),
            formats: [`iife`],
            name: `intenticPlayingPage`,
            fileName: () => `playing.js`,
        },
    },
});
