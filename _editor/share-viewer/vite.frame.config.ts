import { defineConfig, type Plugin } from "vite";

// The frame's origin is opaque (sandboxed without allow-same-origin), so a module script, which is always fetched in
// CORS mode, would be refused by a share host that sends no Access-Control-Allow-Origin on /assets. Its bootstrap goes
// out as one classic, deferred script instead.
const classicScript = (): Plugin => ({
    name: `share-viewer:classic-frame-script`,
    enforce: `post`,
    transformIndexHtml: {
        order: `post`,
        handler: (html) => html.replace(/<script type="module" crossorigin src=/g, `<script defer src=`),
    },
});

// frame.html alone, into the dist/ vite.config.ts has just built: the frame's bootstrap is a few kilobytes that share
// no chunk with the viewer, so nothing of the page that holds the key is ever loaded into the frame.
export default defineConfig({
    base: `/`,
    plugins: [classicScript()],
    build: {
        outDir: `dist`,
        emptyOutDir: false,
        target: `es2022`,
        modulePreload: false,
        rollupOptions: { input: { frame: `frame.html` }, output: { format: `iife` } },
    },
});
