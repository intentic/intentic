import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

/* @intentic/sandbox-contract and the @intentic packages it brings in: schemas and constants, nothing that runs on import. */
const SIDE_EFFECT_FREE = /[\\/](?:_shared[\\/]sandbox-contract|_tools[\\/](?:base|constants))[\\/]/;

/* The UI bundle: dist/extension.js, one file, the host's modules external. Runs first, so it is the build that empties dist/. */
export default defineConfig({
    plugins: [vue()],
    build: {
        outDir: "dist",
        lib: { entry: "src/index.ts", formats: ["es"], fileName: () => "extension.js" },
        rollupOptions: {
            external: ["vue", "@tanstack/vue-query", "@intentic/extension-api", "@intentic/extension-ui"],
            // Keeps only the contract modules the code imports: they are declarations, but the package does not say so.
            treeshake: { moduleSideEffects: (id: string) => (SIDE_EFFECT_FREE.test(id) ? false : undefined) },
            // The views and the locale files are dynamic imports; a blob-loaded bundle has no URL to fetch chunks from.
            output: { codeSplitting: false, minify: true },
        },
    },
});
