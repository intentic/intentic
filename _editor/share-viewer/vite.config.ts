import { join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { repoRoot } from "@intentic/constants/node";
import { defaultClientConditions, defineConfig } from "vite";
import { sharePageEnvironment } from "../share-view/vite.app-environment.ts";
import { fileSelectors } from "../web/vite.selectors.ts";

// Builds the page a shared link opens on the share host: index.html, the viewer, which holds the link's key, at the
// host's root with `base: "/"`. frame.html, the opaque frame a shared HTML page runs in, is built after it into the
// same dist/ by vite.frame.config.ts. The platform serves the two with different CSPs, so neither leans on an inline
// script.

const fromRoot = (path: string): string => join(repoRoot(import.meta.url), path);

export default defineConfig({
    base: `/`,
    plugins: [sharePageEnvironment(), vue(), tailwindcss(), fileSelectors()],
    resolve: {
        alias: {
            "@intentic/share-view/mount": fromRoot("_editor/share-view/src/mount.ts"),
            // The viewer's routes alone, not the ingress barrel: that one carries every machine route's schemas, a
            // quarter of a megabyte a recipient's phone has no use for.
            "@intentic/api-contract/ingress/share-schemas": fromRoot("_shared/api-contract/src/ingress/share-schemas.ts"),
            "@intentic/web": fromRoot("_editor/web/src"),
            "@intentic/ui/src": fromRoot("_editor/ui/src"),
        },
        // Every workspace package at its source, as the app's own build reads them (../web/vite.shared.ts).
        conditions: [`@intentic/src`, ...defaultClientConditions],
    },
    optimizeDeps: {
        include: [`shiki/core`, `shiki/engine/javascript`, `@shikijs/themes/light-plus`, `@shikijs/themes/dark-plus`],
    },
    build: {
        outDir: `dist`,
        emptyOutDir: true,
        // A recipient's browser is whatever their mail or chat app opened the link in.
        target: `es2022`,
        // Nothing inlined as a data: URL: the page's CSP lets fonts and scripts come from `'self'` only.
        assetsInlineLimit: 0,
        // frame.html is built on its own (vite.frame.config.ts), so the frame shares no chunk with the viewer.
        rollupOptions: { input: { index: `index.html` } },
    },
});
