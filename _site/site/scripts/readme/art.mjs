// The site's ornaments and the app's provider marks, read from the modules that own them, for every README picture.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";

export const REPO = repoRoot(import.meta.url);
export const FONTS = join(REPO, "_editor/web/public/fonts");
export const PLATES = join(REPO, "_site/site/src/assets/plate");

// The ornaments live in a TypeScript module the site compiles; read as text, the way scripts/lotus.mjs reads them.
const ORNAMENTS = readFileSync(join(REPO, "_site/site/src/components/ornaments.ts"), "utf8");
const ornament = (name) => {
    const body = new RegExp(`export const ${name} = \`([\\s\\S]*?)\`;`, "u").exec(ORNAMENTS)?.[1];
    if (body === undefined) {
        throw new Error(`ornaments.ts no longer exports ${name}`);
    }
    return body;
};
const LOTUS_PETALS = ornament("LOTUS_PETALS");
export const LOTUS = `<svg viewBox="0 -1.3 32 32" fill="currentColor" aria-hidden="true">${LOTUS_PETALS}</svg>`;
// The carved frame's turned corner and the lozenge. The site's own pages no longer draw either (they wear the editor's
// plates), so the README pictures are their last consumer and keep the drawings here.
export const CORNER = `<svg viewBox="0 0 44 44" fill="none" aria-hidden="true">
  <g stroke="currentColor" stroke-width="1.1" stroke-linecap="round">
    <path d="M43 1H13.5A12.5 12.5 0 0 0 1 13.5V43"/>
    <path d="M43 7H16a9 9 0 0 0-9 9v27" opacity=".55"/>
    <path d="M25 1c0 3.9-3.1 7-7 7"/>
    <path d="M1 25c3.9 0 7-3.1 7-7"/>
  </g>
  <path d="M12.5 8.6 16.4 12.5 12.5 16.4 8.6 12.5z" stroke="currentColor" stroke-width="1" fill="none"/>
</svg>`;
export const LOZENGE = `<svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
  <path d="M6 .8 11.2 6 6 11.2.8 6z" stroke="currentColor" stroke-width="1.1"/>
  <path d="M6 3.6 8.4 6 6 8.4 3.6 6z" fill="currentColor" opacity=".55"/>
</svg>`;

// The provider marks the app draws (24x24, currentColor), read from the same shared module the chat and the site use.
const LOGOS = readFileSync(join(REPO, "_tools/constants/src/provider-logos.ts"), "utf8");
export const providerMark = (brand) => {
    const path = new RegExp(`\\n\\s+${brand}: \`([^\`]+)\``, "u").exec(LOGOS)?.[1];
    if (path === undefined) {
        throw new Error(`provider-logos.ts has no mark for ${brand}`);
    }
    const rule = brand === "grok" || brand === "zai" ? ` fill-rule="evenodd"` : "";
    return `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${path}"${rule}/></svg>`;
};

/** The four turned corners of a carved frame. */
export const corners = () => ["tl", "tr", "bl", "br"].map((at) => `<i class="corner ${at}">${CORNER}</i>`).join("");
