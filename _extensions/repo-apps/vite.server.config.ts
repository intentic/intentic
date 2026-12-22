import { defineConfig, type Plugin } from "vite";

/* The yaml parser's token markers are control characters ("\x02", "\x18", "\x1f") that the bundler prints as raw bytes,
   and a committed bundle holding them reads as binary to git. Written back as escapes: the same strings at runtime. */
const escapeControlBytes = (): Plugin => ({
    name: "escape-control-bytes",
    generateBundle: (_options, bundle) => {
        for (const chunk of Object.values(bundle)) {
            if (chunk.type === "chunk") {
                chunk.code = chunk.code.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, (byte) => `\\u${byte.charCodeAt(0).toString(16).padStart(4, "0")}`);
            }
        }
    },
});

/* The backend bundle: dist/server.js, the manifest's `server` entry. Nothing but node builtins exists at runtime, so everything else is bundled in. */
export default defineConfig({
    plugins: [escapeControlBytes()],
    build: {
        ssr: "src/server/server.ts",
        outDir: "dist",
        emptyOutDir: false,
        target: "node22",
        /* Whitespace only, with nothing renamed or rewritten: the bundle is committed, and unminified it is tens of thousands of
           lines in every change that rebuilds it. Function names survive, so a stack trace still reads. */
        rollupOptions: { output: { entryFileNames: "server.js", minify: { compress: false, mangle: false, codegen: { removeWhitespace: true } } } },
    },
    ssr: { noExternal: true },
});
