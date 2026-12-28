import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { defaultClientConditions, defineConfig } from "vite";
import { appearance } from "../web/vite.appearance.ts";
import { fileSelectors } from "../web/vite.selectors.ts";
import { LOCAL_ALIASES } from "./vite.local.config.ts";

// The launcher window's UI. Dev server port is pinned for tauri.conf.json's devUrl; the production
// build is plain static files bundled into the app (frontendDist: ../dist).
export default defineConfig({
    /* The analytics key, baked in at build time, this app is a compiled binary. */
    define: {
        __POSTHOG_KEY__: JSON.stringify(process.env.POSTHOG_KEY ?? ``),
        __POSTHOG_HOST__: JSON.stringify(process.env.POSTHOG_HOST ?? `https://us.i.posthog.com`),
    },
    plugins: [appearance(), vue(), tailwindcss(), fileSelectors()],
    resolve: {
        // Workspace libraries from source, as the editor's build reads them (../web/vite.shared.ts says why).
        conditions: [`@intentic/src`, ...defaultClientConditions],
        // System settings keeps this PC's sandboxes with the modules of the local face's Devices (src/device).
        alias: LOCAL_ALIASES,
    },
    clearScreen: false,
    server: {
        host: `localhost`,
        port: 47146,
        strictPort: true,
        // The local face's dev server (vite.local.config.ts), under the path its windows open in a built app.
        proxy: { "/files": { target: `http://127.0.0.1:47147`, ws: true } },
    },
    build: {
        rolldownOptions: { input: { index: `index.html`, offline: `offline.html` } },
        outDir: `dist`,
        emptyOutDir: true,
        target: `es2024`,
    },
});
