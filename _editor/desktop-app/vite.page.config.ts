import { join } from "node:path";
import { packageRoot, repoRoot } from "@intentic/constants/node";
import { defineConfig } from "vite";

// The script Intentic Browser runs on each web page for Passwords (src-tauri/src/browser/passwords.rs): the extension's
// own, over the browser's link in place of the extension's worker. One plain file, which the app reads out of its bundle;
// no page of the app's loads it.
export default defineConfig({
    publicDir: false,
    build: {
        outDir: join(packageRoot(import.meta.url), `dist/page`),
        emptyOutDir: true,
        target: `chrome116`,
        lib: {
            entry: join(repoRoot(import.meta.url), `_devices/webext/src/content/intentic-browser.ts`),
            formats: [`iife`],
            name: `intenticPasswordsPage`,
            fileName: () => `passwords.js`,
        },
    },
});
