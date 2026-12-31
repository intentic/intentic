import { defineConfig } from "vite";

// The chat itself: dist/panel.js, which the widget (vite.widget.config.ts) fetches from beside it once somebody goes for the
// button. A classic script too, for the same pages; it hands over what it holds on its own tag (src/widget/host.ts).
export default defineConfig({
    build: {
        lib: { entry: "src/widget/panel/main.ts", formats: ["iife"], name: "IntenticVisitorChatPanel", fileName: () => "panel.js" },
        outDir: "dist",
        emptyOutDir: false,
        target: "es2022",
        minify: true,
        cssCodeSplit: false,
        reportCompressedSize: true,
    },
});
