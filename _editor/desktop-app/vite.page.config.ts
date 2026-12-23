import { join } from "node:path";
import { packageRoot, repoRoot } from "@intentic/constants/node";
import { defineConfig, type Plugin } from "vite";
import { userScriptParts } from "./src/browser/userScripts";

// What Intentic Browser runs on web pages, which the app reads out of its bundle; no page of the app's loads any of it.
// - `passwords.js`, on each, for Passwords (src-tauri/src/browser/passwords.rs): the extension's own, over the browser's
//   link in place of the extension's worker.
// - `scripts.json`, the texts around a user script (src-tauri/src/browser/scripts.rs), each script's own filled in there.
const userScripts = (): Plugin => ({
    name: `intentic-user-scripts`,
    generateBundle() {
        this.emitFile({ type: `asset`, fileName: `scripts.json`, source: JSON.stringify(userScriptParts()) });
    },
});

export default defineConfig({
    publicDir: false,
    plugins: [userScripts()],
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
