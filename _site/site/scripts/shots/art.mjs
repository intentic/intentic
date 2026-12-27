// The site's lotus, the app's provider marks, its faces and its dusk, read from the files that own them and inlined, so a
// scene is one page that loads nothing.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import sharp from "sharp";

const REPO = repoRoot(import.meta.url);
const read = (path) => readFileSync(join(REPO, path), "utf8");

/** Bytes as an address a page can use. */
export const inline = (bytes, type) => `data:${type};base64,${bytes.toString("base64")}`;

// The ornament lives in a TypeScript module the site compiles; read as text, the way scripts/lotus.mjs reads it.
const petals = /export const LOTUS_PETALS = `([\s\S]*?)`;/u.exec(read("_site/site/src/components/ornaments.ts"))?.[1];
if (petals === undefined) {
    throw new Error("ornaments.ts no longer exports LOTUS_PETALS");
}
export const LOTUS = `<svg viewBox="0 -1.3 32 32" fill="currentColor" aria-hidden="true">${petals}</svg>`;

// The provider marks the app draws (24x24, currentColor), from the module the chat and the site share.
const LOGOS = read("_tools/constants/src/provider-logos.ts");
export const providerMark = (brand) => {
    const path = new RegExp(`\\n\\s+${brand}: \`([^\`]+)\``, "u").exec(LOGOS)?.[1];
    if (path === undefined) {
        throw new Error(`provider-logos.ts has no mark for ${brand}`);
    }
    const rule = brand === "grok" || brand === "zai" ? ` fill-rule="evenodd"` : "";
    return `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${path}"${rule}/></svg>`;
};

const face = (family, file, weight) =>
    `@font-face { font-family: "${family}"; font-weight: ${weight}; src: url("${inline(readFileSync(join(REPO, "_editor/web/public/fonts", file)), "font/woff2")}") format("woff2"); }`;
export const FACES = [
    face("Public Sans", "public-sans-100-900-latin.woff2", "100 900"),
    face("Baloo 2", "baloo-2-400-800-latin.woff2", "400 800"),
    face("JetBrains Mono", "jetbrains-mono-100-800-latin.woff2", "100 800"),
].join("\n");

/** The app's Sunset wallpaper, cut to a box of `width` by `height` CSS pixels from its foot, where the hills are. */
export const dusk = async (width, height) =>
    inline(
        await sharp(join(REPO, "_editor/web/src/assets/wallpaper/sunset-dark.png"))
            .resize(width * 2, height * 2, { fit: "cover", position: "bottom" })
            .jpeg({ quality: 92 })
            .toBuffer(),
        "image/jpeg",
    );
