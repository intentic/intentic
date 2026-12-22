import { defineConfig } from "vite";

/* The `whatsapp` CLI: dist/bin/whatsapp, on the agent's PATH via `contributes.bin`; self-contained, shebang as a
 * banner, exec bit set by the build script. */
export default defineConfig({
    build: {
        ssr: "src/bin.ts",
        outDir: "dist/bin",
        emptyOutDir: false,
        target: "node22",
        /* Whitespace only, with nothing renamed or rewritten: the bundle is committed, and unminified it is tens of thousands of
           lines in every change that rebuilds it. Function names survive, so a stack trace still reads. */
        rollupOptions: { output: { entryFileNames: "whatsapp", banner: "#!/usr/bin/env node", minify: { compress: false, mangle: false, codegen: { removeWhitespace: true } } } },
    },
    ssr: { noExternal: true },
});
