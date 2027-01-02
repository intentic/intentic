import { join } from "node:path";
import { packageRoot, repoRoot } from "@intentic/constants/node";
import { defineConfig } from "vite";

// What says to Intentic Browser whether a password can be read on a page (src-tauri/src/browser/engine/shown.rs), in the
// sandboxes' own pages too, as vite.playing.config.ts.
export default defineConfig({
    publicDir: false,
    build: {
        outDir: join(packageRoot(import.meta.url), `dist/page`),
        emptyOutDir: false,
        target: `chrome116`,
        lib: {
            entry: join(repoRoot(import.meta.url), `_devices/page-looks/src/shown/page.ts`),
            formats: [`iife`],
            name: `intenticShownPage`,
            fileName: () => `shown.js`,
        },
    },
});
