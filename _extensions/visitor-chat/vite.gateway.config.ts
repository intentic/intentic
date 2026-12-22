import { defineConfig } from "vite";

/* The gateway bundle: dist/gateway.js, the manifest's `gateway` process (`node dist/gateway.js`, the reply outbox's
writer), with the connector runtime inside it; nothing but node builtins is provided at runtime. */
export default defineConfig({
    build: {
        ssr: "src/gateway/gateway.ts",
        outDir: "dist",
        emptyOutDir: false,
        target: "node22",
        /* Whitespace only, with nothing renamed or rewritten: the bundle is committed, and unminified it is tens of thousands of
           lines in every change that rebuilds it. Function names survive, so a stack trace still reads. */
        rollupOptions: { output: { entryFileNames: "gateway.js", minify: { compress: false, mangle: false, codegen: { removeWhitespace: true } } } },
    },
    ssr: { noExternal: true },
});
