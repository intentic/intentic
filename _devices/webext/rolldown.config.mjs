import { defineConfig } from "rolldown";

// What the manifest and its pages load, one self-contained file each: the background is an ES module, everything a page
// or a content script runs is a classic script.
const bundles = [
    { input: "src/background/main.ts", file: "background.js", format: "esm" },
    { input: "src/content/pair-bridge.ts", file: "pair-bridge.js", format: "iife" },
    { input: "src/content/password-capture.ts", file: "passwords.js", format: "iife" },
    { input: "src/popup/popup.ts", file: "popup.js", format: "iife" },
    { input: "src/popup/passwords-page.ts", file: "passwords-page.js", format: "iife" },
];

export default defineConfig(
    bundles.map(({ input, file, format }) => ({
        input,
        platform: "browser",
        transform: { target: "chrome116" },
        output: { file: `dist/${file}`, format, minify: true, codeSplitting: false },
    })),
);
