import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { bundleRuntimeConfig } from "./vite.runtime-config.ts";

// Inline before Vite hashes the desktop page's scripts. A module or a separate request would arrive after first paint.
const entry = fileURLToPath(new URL(`./appearance.ts`, import.meta.url));
const marker = /<!-- intentic:appearance (web|local|browser|sandbox|copy|offline|demo|card) -->/u;

export const inlineAppearance = async (html: string): Promise<string> => {
    const page = marker.exec(html)?.[1];
    if (page === undefined) {
        return html;
    }
    const script = await bundleRuntimeConfig(entry, { minify: true, define: { APPEARANCE_PAGE: JSON.stringify(page) } });
    return html.replace(marker, () => `<script data-appearance>${script}</script>`);
};

export const appearance = (): Plugin => ({
    name: `intentic-appearance`,
    transformIndexHtml: { order: `pre`, handler: inlineAppearance },
});
