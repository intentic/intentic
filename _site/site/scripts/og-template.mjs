// @ts-check
// The card's look; everything around the picture -- reading the page, running satori/resvg, naming and asserting the
// PNG -- belongs to `ogImages` in @intentic/astro-integrations. A plain satori element tree, `{ type, props }`, not JSX:
// no toolchain needed for one file.
//
// The card wears the site's own look (scripts/look.mjs): its sky behind the words, its board below them. Nothing here says
// which look that is, so a card changes with the page it is of.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ORG_HEADLINE, ORG_PITCH } from "@intentic/site-content/site";
import sharp from "sharp";
import { colour, PLATE, shotFile, wash } from "./look.mjs";
import { BENCH_CARD, benchCard } from "./og-bench.mjs";

// Resolved from this file, not process.cwd(), so the assets are found however the build was invoked.
const REGULAR = fileURLToPath(new URL("./fonts/Inter-Regular.ttf", import.meta.url));
const BOLD = fileURLToPath(new URL("./fonts/Inter-Bold.ttf", import.meta.url));
// The site's display face, for the cards that set a claim in it (og-bench.mjs). Static instances of the variable webfont
// under public/fonts/ (its license is public/fonts/lora-OFL.txt), cut at 400 and 500 with fontTools' instancer, because
// satori reads neither WOFF2 nor a variable font's axes.
const LORA = fileURLToPath(new URL("./fonts/Lora-Regular.ttf", import.meta.url));
const LORA_MEDIUM = fileURLToPath(new URL("./fonts/Lora-Medium.ttf", import.meta.url));
const MARK = fileURLToPath(new URL("./og/mark.png", import.meta.url));

const INK = colour("--color-content");
const HEADLINE = colour("--role-display-ink");
// The lede stands on the sky, where the home page's own steps up from the muted ink.
const LEDE = colour("--role-hero-sub");
const LABEL = colour("--color-gold-bright");
const SCRIM = colour("--color-canvas");
const EDGE = wash("--color-content", 0.12);

const WIDTH = 1200;
const HEIGHT = 628;

// The board is the top of the look's own `stage-run`, drawn 1072x400; the window crops the last 60px, so the picture runs off
// the bottom edge instead of stopping short of it.
const SHOT_W = 1072;
const SHOT_H = 400;
const WINDOW_H = 340;

// The window's drop shadow, and how far past the window's edges the baked sheet reaches (`windowSheet`). The deep
// shadow's 56px blur fades out about 84px from the edge it is cast from; 128 keeps the whole of it.
const WINDOW_SHADOW = "0 4px 10px rgba(0, 0, 0, 0.3), 0 24px 56px -12px rgba(0, 0, 0, 0.7)";
const SHADOW_BLEED = 128;

/**
 * @typedef {import("@intentic/astro-integrations/og-images").OgNode} OgNode
 * @typedef {import("@intentic/astro-integrations/og-images").OgPage} OgPage
 * @typedef {import("@intentic/astro-integrations/og-images").OgTools} OgTools
 */

/**
 * The two Inter faces satori needs, or undefined if the TTFs aren't on disk (an uncommitted checkout still builds;
 * BaseLayout falls back to the static logo).
 * @returns {import("@intentic/astro-integrations/og-images").OgFont[] | undefined}
 */
export function ogFonts() {
    if (!existsSync(REGULAR) || !existsSync(BOLD)) {
        return undefined;
    }
    return [
        { name: "Inter", data: readFileSync(REGULAR), weight: 400, style: "normal" },
        { name: "Inter", data: readFileSync(BOLD), weight: 700, style: "normal" },
        ...(existsSync(LORA) && existsSync(LORA_MEDIUM)
            ? [
                  { name: "Lora", data: readFileSync(LORA), weight: /** @type {const} */ (400), style: /** @type {const} */ ("normal") },
                  { name: "Lora", data: readFileSync(LORA_MEDIUM), weight: /** @type {const} */ (500), style: /** @type {const} */ ("normal") },
              ]
            : []),
    ];
}

/**
 * satori takes an `<img>` src as a data URI or a URL, and a build has no server to fetch from, so every picture on the
 * card is inlined. Returns undefined for a missing file: the card then renders without that element rather than
 * failing the build.
 * @param {string} file
 */
function dataUri(file) {
    return existsSync(file) ? `data:image/png;base64,${readFileSync(file).toString("base64")}` : undefined;
}

/**
 * The look's picture at the card's size, with a veil of the canvas baked over it: `top` behind the words, `foot` where the
 * card ends. Undefined for a missing picture, like any other.
 * @param {number} top
 * @param {number} foot
 */
async function sky(top, foot) {
    if (!existsSync(PLATE)) {
        return undefined;
    }
    const veil = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}"><linearGradient id="v" x2="0" y2="1"><stop stop-color="${SCRIM}" stop-opacity="${top}"/><stop offset="1" stop-color="${SCRIM}" stop-opacity="${foot}"/></linearGradient><rect width="100%" height="100%" fill="url(#v)"/></svg>`;
    const jpeg = await sharp(PLATE)
        .resize(WIDTH, HEIGHT, { fit: "cover", position: "top" })
        .composite([{ input: Buffer.from(veil) }])
        .jpeg({ quality: 90, chromaSubsampling: "4:4:4" })
        .toBuffer();
    return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
}

/** The head of the board, cropped from the shot the site ships, so a card never shows an older app than the page. */
async function boardPicture() {
    const file = shotFile("stage-run");
    if (!existsSync(file)) {
        return undefined;
    }
    const { width = 0 } = await sharp(file).metadata();
    const png = await sharp(file)
        .extract({ left: 0, top: 0, width, height: Math.round((width * SHOT_H) / SHOT_W) })
        .resize(1500)
        .png()
        .toBuffer();
    return `data:image/png;base64,${png.toString("base64")}`;
}

// Drawn once per build, not once per card: every card carries the same pictures.
/** @type {Promise<{ window: string | undefined, mark: string | undefined, dusk: string | undefined, dim: string | undefined }> | undefined} */
let pictures;

/** @param {OgTools} tools */
async function drawPictures(tools) {
    const [board, dusk, dim] = await Promise.all([boardPicture(), sky(0.42, 0.1), sky(0.72, 0.86)]);
    return { window: board === undefined ? undefined : await windowSheet(board, tools), mark: dataUri(MARK), dusk, dim };
}

/**
 * The route, with nothing around it: no leading slash, no trailing slash, no `index.html`. Astro hands the hook a
 * pathname with no leading slash and a trailing one, but the landing page is the row that matters and its spelling is
 * the one a build could change under us, so every caller goes through here rather than matching the raw string.
 * Returns "" for the landing page.
 * @param {string} pathname
 */
function routeOf(pathname) {
    return pathname
        .replace(/^\/+/, "")
        .replace(/index\.html?$/, "")
        .replace(/\/+$/, "");
}

/**
 * The line at the top right, naming the page's section.
 * @param {string} pathname
 */
function eyebrowFor(pathname) {
    const p = `/${routeOf(pathname)}`;
    if (p.startsWith("/docs")) {
        return "Documentation";
    }
    if (p.startsWith("/api")) {
        return "API";
    }
    if (["/where-it-runs", "/cloud", "/server", "/download", "/os", "/phone", "/watch", "/extensions"].some((prefix) => p.startsWith(prefix))) {
        return "The product";
    }
    if (p.startsWith("/compare")) {
        return "Compare";
    }
    if (p.startsWith("/guides")) {
        return "Guides";
    }
    if (p === "/faq") {
        return "FAQ";
    }
    return "intentic.dev";
}

/**
 * @param {Record<string, string | number>} style
 * @param {string | OgNode[]} children
 * @returns {OgNode}
 */
const box = (style, children) => ({ type: "div", props: { style, children } });

/**
 * @param {string} src
 * @param {Record<string, string | number>} style
 * @returns {OgNode}
 */
const img = (src, style) => ({ type: "img", props: { src, style } });

/**
 * Three sizes, picked off the title's length. satori cannot measure text for us, so the alternative to a ladder is a
 * headline that silently overruns the card on the longest page titles.
 * @param {string} title
 */
function headlineSize(title) {
    if (title.length <= 34) {
        return 58;
    }
    return title.length <= 58 ? 48 : 40;
}

/**
 * The window the board stands in, finished: its shadow, its round corners, its hairline and the board, on a transparent
 * sheet reaching SHADOW_BLEED past it on every side.
 *
 * Drawn once per build and laid on each card at its own size, because a card is a page's build time: resvg spent ~620 ms a
 * card blurring the shadow (satori sizes a blur's filter region at several times the box it shadows) and ~150 more
 * resampling the board, both the same on every page.
 * @param {string} board
 * @param {OgTools} tools
 */
async function windowSheet(board, { rasterize }) {
    const width = SHOT_W + 2 * SHADOW_BLEED;
    const height = WINDOW_H + 2 * SHADOW_BLEED;
    const frame = { display: "flex", width: SHOT_W, height: WINDOW_H, borderRadius: "14px 14px 0 0" };
    const sheet = box({ display: "flex", position: "relative", width, height, padding: SHADOW_BLEED }, [
        box({ ...frame, boxShadow: WINDOW_SHADOW }, []),
        box(
            {
                ...frame,
                position: "absolute",
                left: SHADOW_BLEED,
                top: SHADOW_BLEED,
                border: `1px solid ${EDGE}`,
                borderBottom: "none",
                overflow: "hidden",
            },
            [img(board, { width: SHOT_W, height: SHOT_H })],
        ),
    ]);
    const png = await rasterize(sheet, { width, height });
    return `data:image/png;base64,${png.toString("base64")}`;
}

/**
 * @param {OgPage} page
 * @param {OgTools} tools
 * @returns {Promise<OgNode>}
 */
export async function ogCard({ pathname, title, description, card }, tools) {
    const { window, mark, dusk, dim } = await (pictures ??= drawPictures(tools));
    // A page that hands over its figures (the benchmark pages) is shared as those figures, not as the product shot.
    if (card !== undefined) {
        return benchCard(BENCH_CARD.parse(card), { mark, sky: dim });
    }
    const landing = routeOf(pathname) === "";
    // The platform renders the page title as the link's own heading, directly under this picture. Repeating it here
    // spends the card's only headline on a sentence the reader is already being shown, so the landing card opens the way
    // the page itself does: its headline, then its pitch.
    const headline = landing ? ORG_HEADLINE : title;
    const sub = landing ? ORG_PITCH : description;

    return box(
        {
            position: "relative",
            width: WIDTH,
            height: HEIGHT,
            display: "flex",
            flexDirection: "column",
            background: SCRIM,
            padding: "56px 64px 0 64px",
            color: INK,
            fontFamily: "Inter",
            overflow: "hidden",
        },
        [
            ...(dusk === undefined ? [] : [img(dusk, { position: "absolute", left: 0, top: 0, width: WIDTH, height: HEIGHT })]),
            box({ display: "flex", alignItems: "center", width: "100%" }, [
                ...(mark === undefined ? [] : [img(mark, { width: 40, height: 40, borderRadius: 10, marginRight: 14 })]),
                box({ fontSize: 30, fontWeight: 700, letterSpacing: -0.4 }, "intentic"),
                box(
                    { marginLeft: "auto", fontSize: 19, color: LABEL, fontWeight: 600, letterSpacing: 2, textTransform: "uppercase" },
                    eyebrowFor(pathname),
                ),
            ]),
            box(
                {
                    flexShrink: 0,
                    fontSize: headlineSize(headline),
                    fontWeight: 700,
                    color: HEADLINE,
                    marginTop: 34,
                    lineHeight: 1.12,
                    letterSpacing: -1,
                    maxWidth: 980,
                },
                headline,
            ),
            // A page whose description repeats its title arrives without one; drop the block, don't repeat the sentence.
            ...(sub === undefined
                ? []
                : [box({ flexShrink: 0, fontSize: 24, color: LEDE, marginTop: 18, marginBottom: 24, lineHeight: 1.35, maxWidth: 880 }, sub)]),
            // `marginTop: auto` pins the window to the bottom, and a title too long for the gap above it pushes it down rather
            // than running its last line into it: the window is cropped by the card's foot either way.
            ...(window === undefined
                ? []
                : [
                      box({ display: "flex", position: "relative", flexShrink: 0, marginTop: "auto", width: SHOT_W, height: WINDOW_H }, [
                          img(window, {
                              position: "absolute",
                              left: -SHADOW_BLEED,
                              top: -SHADOW_BLEED,
                              width: SHOT_W + 2 * SHADOW_BLEED,
                              height: WINDOW_H + 2 * SHADOW_BLEED,
                          }),
                      ]),
                  ]),
        ],
    );
}
