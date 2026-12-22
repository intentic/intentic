import { defineConfig } from "vite";

/* The backend bundle: dist/server.js, the manifest's `server` entry. Nothing but node builtins is provided at runtime (an
   install runs no package install), so every dependency is bundled in.
   SQLite is node:sqlite, a builtin of the Node that runs extension backends, so it stays an import. */
export default defineConfig({
    build: {
        ssr: "src/server/server.ts",
        outDir: "dist",
        emptyOutDir: false,
        target: "node24",
        /* Whitespace only, with nothing renamed or rewritten: the bundle is committed, and unminified it is tens of thousands of
           lines in every change that rebuilds it. Function names survive, so a stack trace still reads. */
        rollupOptions: { output: { entryFileNames: "server.js", minify: { compress: false, mangle: false, codegen: { removeWhitespace: true } } } },
    },
    ssr: { noExternal: true },
});
