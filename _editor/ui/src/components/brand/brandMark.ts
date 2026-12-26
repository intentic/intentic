import { type BrandPalette, brandPalette, officialHex } from "../../lib/brandColor.js";

// Caches fetched brands at module scope, not inside <BrandMark>'s `<script setup>` (whose top-level `const`s are
// per-instance and share nothing). Same sibling-module split as ImageView, BarChart and ChangeStatusMark.

/** What one fetched brand yields: the shape to mask with, and the four colours to paint it in. */
export interface Brand {
    /** A complete CSS `mask-image` value, quoted and ready to use. */
    readonly mask: string;
    readonly palette: BrandPalette;
}

// Quoted, not interpolated bare: encodeURIComponent leaves `(`, `)` and `'` unescaped, and an unescaped paren in a
// bare `url(data:…)` ends the value early and paints a filled square.
const maskValue = (svg: string): string => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

// Sniffs rather than parses: catches garbage (truncated fields, wrong pastes), not attacks — the `<img>` sink is
// what makes any script inert regardless. Returns undefined to drop to the tier below.
export const artSrc = (art: string | undefined): string | undefined => {
    if (art === undefined) {
        return undefined;
    }
    const svg = art.trim();
    // Requires the closing `</svg>` tag and non-empty body, to catch truncated input and reject an empty root.
    if (!svg.startsWith(`<`) || !/<svg[\s>]/iu.test(svg) || !svg.endsWith(`</svg>`) || /<script[\s>]/iu.test(svg)) {
        return undefined;
    }
    const openEnd = svg.indexOf(`>`, svg.search(/<svg[\s>]/iu));
    const closeStart = svg.lastIndexOf(`</svg>`);
    if (openEnd === -1 || closeStart <= openEnd || svg.slice(openEnd + 1, closeStart).trim() === ``) {
        return undefined;
    }
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
};

// Keyed by URL, so concurrent requests share one promise; failures cache too, since retrying won't fix a 404.
const brands = new Map<string, Promise<Brand | undefined>>();
// What each of them came to, for a mark to be drawn with from its first frame.
const answered = new Map<string, Brand | undefined>();

// A MARK IS DRAWN BEFORE ITS BRAND IS ASKED FOR (2026-12-26). A catalog of fifty tiles started fifty requests in the middle
// of drawing them, a tenth of the time the page took to appear; what a mark shows until its brand answers is on screen a
// frame sooner without them. Together after the frame, or a moment later where none comes (a hidden page).
const FRAME_MOST_MS = 100;
let asks: (() => void)[] = [];
const askAfterFrame = (ask: () => void): void => {
    if (asks.push(ask) > 1) {
        return;
    }
    const askAll = (): void => {
        clearTimeout(cap);
        const now = asks;
        asks = [];
        for (const each of now) {
            each();
        }
    };
    const cap = setTimeout(askAll, FRAME_MOST_MS);
    if (`requestAnimationFrame` in globalThis) {
        requestAnimationFrame(() => setTimeout(askAll, 0));
    }
};

/** The CDN URL for a simple-icons slug, or undefined for no slug. */
export const brandUrl = (logo: string | undefined): string | undefined =>
    // Slug only: a `/hex` some manifests pinned was an old workaround that would override the real brand colour.
    logo === undefined ? undefined : `https://cdn.simpleicons.org/${logo.split(`/`)[0]}`;

/** What a CDN url's brand is already known to be: nothing for one not asked, not answered yet, or that has none. */
export const knownBrand = (url: string | undefined): Brand | undefined => (url === undefined ? undefined : answered.get(url));

/** The brand behind a CDN url: its official colour in both schemes, and the mark as a mask. */
export const loadBrand = (url: string): Promise<Brand | undefined> => {
    const cached = brands.get(url);
    if (cached !== undefined) {
        return cached;
    }
    // no-referrer: an icon CDN shouldn't learn which sandbox is looking, or which of its brands it has installed.
    const pending = new Promise<void>(askAfterFrame)
        .then(() => fetch(url, { referrerPolicy: `no-referrer` }))
        .then(async (response) => {
            if (!response.ok) {
                return undefined;
            }
            const svg = await response.text();
            const hex = officialHex(svg);
            const palette = hex === undefined ? undefined : brandPalette(hex);
            // Mask is built from the same fetched text, so the shape costs no second request. No colour in the document
            // (a
            // redirect or error page served as 200) means no logo tier at all — falls to the glyph instead.
            return palette === undefined ? undefined : { mask: maskValue(svg), palette };
        })
        .catch(() => undefined);
    void pending.then((brand) => answered.set(url, brand));
    brands.set(url, pending);
    return pending;
};

const MASK_OPEN = `url("data:image/svg+xml,`;

/**
 * A brand's mark on its tile as one picture, `share` of the tile across and in `ink` on `ground`: for whoever draws it where
 * the CDN cannot be asked. Undefined for a document with no drawing in it.
 */
export const brandPicture = ({ mask }: Brand, ground: string, ink: string, share: number): string | undefined => {
    const svg = decodeURIComponent(mask.slice(MASK_OPEN.length, -2));
    const [, root = ``, drawing = ``] = /<svg([^>]*)>([\s\S]*)<\/svg>/iu.exec(svg) ?? [];
    if (drawing === ``) {
        return undefined;
    }
    const box = /viewBox="([\d\s.-]+)"/iu.exec(root)?.[1] ?? `0 0 24 24`;
    const at = (100 - share * 100) / 2;
    const size = share * 100;
    const tile =
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="${ground}"/>` +
        `<svg x="${at}" y="${at}" width="${size}" height="${size}" viewBox="${box}" fill="${ink}">${drawing.replace(/<title>[\s\S]*?<\/title>/giu, ``)}</svg></svg>`;
    return `data:image/svg+xml,${encodeURIComponent(tile)}`;
};
