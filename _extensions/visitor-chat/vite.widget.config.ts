import { defineConfig } from "vite";

// The widget a customer's page loads: dist/widget.js, served by the backend at /door/intentic.visitor-chat/widget.js.
// One self-contained IIFE a customer drops on their page with a single <script>. IIFE (not ESM) because the embed must
// work as a plain classic script on any site, however old. The button alone, since every page view pays for it; the chat
// behind it is a script of its own (vite.panel.config.ts). Both run after the UI build, the one that empties dist/.
export default defineConfig({
    build: {
        lib: { entry: "src/widget/main.ts", formats: ["iife"], name: "IntenticVisitorChat", fileName: () => "widget.js" },
        outDir: "dist",
        emptyOutDir: false,
        // The floor for the APIs the widget uses unguarded (crypto.randomUUID, ReadableStream iteration via
        // getReader, custom elements). Anything older gets no chat rather than a broken one.
        target: "es2022",
        minify: true,
        // No CSS pipeline: the widget's styles are template strings its shadow root wears (launcher-styles.ts, panel/styles.ts),
        // which is what keeps the artifact one file and the host page's stylesheet out of it.
        cssCodeSplit: false,
        reportCompressedSize: true,
    },
});
