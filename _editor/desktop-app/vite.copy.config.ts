import { join } from "node:path";
import { packageRoot, repoRoot } from "@intentic/constants/node";
import { defineConfig } from "vite";
import { shared } from "../web/vite.shared.ts";
import { contentPolicy, LOCAL_ALIASES, platformOrigin, SANDBOX_POLICY } from "./vite.local.config.ts";

// A sandbox's own copy of the editor: one HTML page, served by its daemon at /editor/. This is deliberately a separate
// build from the desktop app's two faces: its output is baked into the sandbox image, with no Tauri APIs or launcher.
const fromRoot = (path: string): string => join(repoRoot(import.meta.url), path);
const here = (path: string): string => join(packageRoot(import.meta.url), path);

// The page talks only to the daemon that served it. The explicit WebSocket schemes are needed because browsers do not
// uniformly read 'self' as covering ws/wss; no HTTP platform, analytics, IPC or other daemon origin is allowed.
const COPY_POLICY = {
    ...SANDBOX_POLICY,
    "connect-src": [`'self'`, `ws:`, `wss:`],
} satisfies Readonly<Record<string, readonly string[]>>;

export default defineConfig({
    ...shared,
    define: { ...shared.define, __POSTHOG_KEY__: JSON.stringify(``), __POSTHOG_HOST__: JSON.stringify(``) },
    plugins: [...shared.plugins, platformOrigin(), contentPolicy(COPY_POLICY)],
    resolve: { ...shared.resolve, alias: LOCAL_ALIASES },
    base: `/editor/`,
    publicDir: fromRoot(`_editor/web/public`),
    build: {
        outDir: here(`dist/copy`),
        emptyOutDir: true,
        target: `es2024`,
        modulePreload: false,
        cssCodeSplit: false,
        rolldownOptions: { input: { copy: here(`copy.html`) } },
    },
});
