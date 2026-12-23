import { join } from "node:path";
import { packageRoot, repoRoot } from "@intentic/constants/node";
import { defineConfig, type Plugin } from "vite";
import { resources } from "../../_devices/page-looks/src/blocker/bundle";

// The script that decides how pages look in Intentic Browser (src-tauri/src/browser/looks.rs), beside those of
// vite.page.config.ts, which is built first and empties their folder: a script of this shape is a build of its own. With
// it, what the filter lists may name (`blocker.json`, src-tauri/src/browser/blocker.rs).
const blocker = (): Plugin => ({
    name: `intentic-blocker`,
    generateBundle() {
        this.emitFile({ type: `asset`, fileName: `blocker.json`, source: JSON.stringify(resources()) });
    },
});

export default defineConfig({
    publicDir: false,
    plugins: [blocker()],
    build: {
        outDir: join(packageRoot(import.meta.url), `dist/page`),
        emptyOutDir: false,
        target: `chrome116`,
        lib: {
            entry: join(repoRoot(import.meta.url), `_devices/page-looks/src/page.ts`),
            formats: [`iife`],
            name: `intenticLooksPage`,
            fileName: () => `looks.js`,
        },
    },
});
