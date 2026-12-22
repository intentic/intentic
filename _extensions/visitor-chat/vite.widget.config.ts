import { defineConfig } from "vite";

// The widget a customer's page loads: dist/widget.js, served by the backend at /door/intentic.visitor-chat/widget.js.
// One self-contained IIFE a customer drops on their page with a single <script>. IIFE (not ESM) because the embed must
// work as a plain classic script on any site, however old; one file, since a second chunk would need a base URL the
// widget can't know before it has parsed its own script tag. Runs last: the UI build is the one that empties dist/.
export default defineConfig({
    build: {
        lib: { entry: "src/widget/main.ts", formats: ["iife"], name: "IntenticVisitorChat", fileName: () => "widget.js" },
        outDir: "dist",
        emptyOutDir: false,
        // The floor for the APIs the widget uses unguarded (crypto.randomUUID, ReadableStream iteration via
        // getReader, custom elements). Anything older gets no chat rather than a broken one.
        target: "es2022",
        minify: true,
        // No CSS pipeline: the widget's styles are a template string injected into its shadow root (styles.ts),
        // which is what keeps the artifact one file and the host page's stylesheet out of it.
        cssCodeSplit: false,
        reportCompressedSize: true,
    },
});
