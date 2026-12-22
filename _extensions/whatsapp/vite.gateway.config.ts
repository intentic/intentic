import { defineConfig } from "vite";

/* The gateway process: dist/gateway.js, what the manifest's autoStart process runs as `node dist/gateway.js`; nothing
 * but node builtins is provided at runtime, so baileys, the WASM bridge and the @intentic SDK all ride inside. The one
 * exception is sharp: a native module (a per-platform .node plus libvips) no bundle can carry, which baileys imports
 * optionally to thumbnail a photo it sends; left external, that import fails in a clone and baileys sends the photo
 * without a thumbnail, as it does wherever sharp is absent. This build runs first and empties dist/, so a hashed chunk
 * from an earlier build never lingers in the committed tree. */
export default defineConfig({
    build: {
        ssr: "src/gateway.ts",
        outDir: "dist",
        emptyOutDir: true,
        target: "node22",
        /* Whitespace only, with nothing renamed or rewritten: the bundle is committed, and unminified it is tens of thousands of
           lines in every change that rebuilds it. Function names survive, so a stack trace still reads. */
        rollupOptions: { output: { entryFileNames: "gateway.js", minify: { compress: false, mangle: false, codegen: { removeWhitespace: true } } } },
    },
    ssr: { noExternal: true, external: ["sharp"] },
});
