// The README's pictures and the press kit's cover: photographs of the app in a window or a phone, and drawn diagrams, each a
// small HTML page in the app's Sunset colours, rendered at 2x. One set for both of GitHub's colour schemes, as the app and the
// site open in Sunset whatever a reader's system says.
import { ORG_HEADLINE, ORG_PITCH } from "@intentic/site-content/site";
import { chromium } from "playwright";
import sharp from "sharp";
import { dusk, FACES, inline, LOTUS } from "./art.mjs";
import { DIAGRAMS } from "./diagrams.mjs";

// Sunset resolved to the roles a picture needs (src/styles/looks/sunset.css).
const BASE_CSS = `
${FACES}
:root {
  --ink: #efe3cd; --muted: #b7a68d; --subtle: #a8977c;
  --gold: #c9a05c; --gold-bright: #e5c489; --ember: #e07b27; --ember-ink: #f59b3f; --ember-wash: rgb(224 123 39 / 0.1);
  --line: rgb(196 208 245 / 0.1); --line-strong: rgb(196 208 245 / 0.17); --line-bright: rgb(196 208 245 / 0.3);
  --window: #171c29; --rail: #141926; --panel: oklch(15.6% 0.02 267); --card: #171c29;
  --ok: oklch(76% 0.1 150);
  --shadow: 0 0 0 1px rgb(6 8 16 / 0.35), 0 26px 50px -22px rgb(6 8 16 / 0.75);
}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { background: transparent; }
body { font-family: "Public Sans", sans-serif; color: var(--ink); -webkit-font-smoothing: antialiased; }
.lotus { display: inline-block; color: var(--ember); }
.lotus svg { display: block; width: 100%; height: 100%; }
.win { position: relative; border-radius: 14px; overflow: hidden; background: var(--window); box-shadow: var(--shadow); }
.win::after { content: ""; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 1px var(--line-strong); }
.win .rail { background: var(--rail); }
.win img { display: block; width: 100%; }
.phone { position: relative; border-radius: 40px; padding: 8px; background: #07090f; box-shadow: var(--shadow), inset 0 0 0 1px var(--line-bright); }
.phone .screen { position: relative; border-radius: 32px; overflow: hidden; }
.phone .screen img { display: block; width: 100%; }
.phone .status { position: relative; height: 30px; display: flex; align-items: center; justify-content: space-between;
  padding: 0 22px 0 26px; font: 600 11.5px/1 "Public Sans"; }
.phone .status svg { height: 10px; }
.phone .island { position: absolute; top: 8px; left: 50%; width: 74px; height: 20px; transform: translateX(-50%); border-radius: 12px; background: #000; }
`;

const png = (bytes) => inline(bytes, "image/png");

/** A photograph in the site's window: rounded, under the app's bare bar, which is 30px of a window drawn full size. */
const windowFrame = async ({ raw, name, width }) => {
    const pixels = (await sharp(raw.get(name)).metadata()).width;
    return `<div class="win" style="width:${width}px"><div class="rail" style="height:${Math.round((30 * width * 2) / pixels)}px"></div><img src="${png(raw.get(name))}"></div>`;
};

const STATUS_ICONS = `<svg viewBox="0 0 46 10" fill="currentColor" aria-hidden="true"><rect x="0" y="6" width="2.4" height="4" rx=".6"/><rect x="3.6" y="4.5" width="2.4" height="5.5" rx=".6"/><rect x="7.2" y="3" width="2.4" height="7" rx=".6"/><rect x="10.8" y="1.2" width="2.4" height="8.8" rx=".6"/><path d="M22 2.2a8.5 8.5 0 0 1 6.1 2.5l-1.1 1.1A7 7 0 0 0 22 3.8a7 7 0 0 0-5 2l-1.1-1.1A8.5 8.5 0 0 1 22 2.2zm0 3a5.5 5.5 0 0 1 3.9 1.6l-1.1 1.1a4 4 0 0 0-5.6 0l-1.1-1.1A5.5 5.5 0 0 1 22 5.2zm0 3a2.4 2.4 0 0 1 1.7.7L22 10.6l-1.7-1.7a2.4 2.4 0 0 1 1.7-.7z"/><rect x="31.5" y="1" width="12" height="8" rx="2.2" fill="none" stroke="currentColor" stroke-opacity=".5"/><rect x="33" y="2.5" width="8" height="5" rx="1.1"/><rect x="44.3" y="3.6" width="1.4" height="2.8" rx=".6" opacity=".5"/></svg>`;

/** A photograph on a phone, whose status bar takes the colour of the app's own top edge. */
const phoneFrame = async ({ raw, name, width }) => {
    const { data } = await sharp(raw.get(name)).extract({ left: 600, top: 2, width: 1, height: 1 }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return `<div class="phone" style="width:${width}px"><div class="screen" style="background:rgb(${data.join(" ")})">
        <div class="status"><span>9:41</span><span class="island"></span>${STATUS_ICONS}</div><img src="${png(raw.get(name))}"></div></div>`;
};

/** A README picture that is one photograph in its window. */
const framed = (name) => ({
    name,
    of: [name],
    css: ".pad { display: inline-block; padding: 10px 26px 40px; }",
    html: async ({ raw }) => `<div class="pad">${await windowFrame({ raw, name, width: 880 })}</div>`,
    selector: ".pad",
});

/** The product in one picture, for a link to it: the lotus, the headline, and the board running off the edge before the dusk. */
const card = ({ width, height, ...scene }) => ({
    ...scene,
    of: ["hero-app"],
    resize: { width, height },
    selector: ".card",
    css: `
      .card { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; background-size: cover; }
      /* The words stand on the sky's own dark, not on the sun. */
      .card::before { content: ""; position: absolute; inset: 0; background: linear-gradient(90deg, rgb(9 12 21 / 0.86), rgb(9 12 21 / 0.7) 42%, transparent 72%); }
      .words { position: absolute; left: 72px; top: 92px; width: 500px; }
      .brand { display: flex; align-items: center; gap: 12px; color: var(--ember-ink); font: 600 40px/1 "Baloo 2"; }
      .brand .lotus { width: 46px; height: 46px; }
      .line { margin-top: 40px; font: 600 52px/1.12 "Public Sans"; letter-spacing: -0.025em; }
      .sub { margin-top: 24px; font: 400 22px/1.45 "Public Sans"; color: #d9ccb6; }
      .shot { position: absolute; left: ${width / 2}px; top: 96px; }`,
    html: async ({ raw }) => `<div class="card" style="background-image:url('${await dusk(width, height)}')">
        <div class="words"><div class="brand"><span class="lotus">${LOTUS}</span>intentic</div><div class="line">${ORG_HEADLINE}</div><div class="sub">${ORG_PITCH}</div></div>
        <div class="shot">${await windowFrame({ raw, name: "hero-app", width: 900 })}</div></div>`,
});

/** `of` names the photographs a scene is made of. */
export const SCENES = [
    // The board and a plan waiting for a yes, and the same board on a phone, in front of the app's own dusk.
    {
        name: "hero",
        of: ["hero-app", "phone-board"],
        selector: ".hero",
        css: `
          .hero { position: relative; width: 1280px; height: 740px; overflow: hidden; border-radius: 18px; background-size: cover; }
          .hero .app { position: absolute; left: 54px; top: 74px; }
          .hero .hand { position: absolute; right: 54px; top: 112px; }`,
        html: async ({ raw }) => `<div class="hero" style="background-image:url('${await dusk(1280, 740)}')">
            <div class="app">${await windowFrame({ raw, name: "hero-app", width: 896 })}</div>
            <div class="hand">${await phoneFrame({ raw, name: "phone-board", width: 236 })}</div></div>`,
    },
    // The repository's social preview, which GitHub takes by hand only (Settings, Social preview) and in no WebP.
    card({ name: "social", format: "jpg", width: 1280, height: 640 }),
    // The press kit's cover, for the field a directory shows at the head of a listing.
    card({ name: "cover-1200x630", format: "png", width: 1200, height: 630, kit: true }),
    // Three phones: the board, an agent's report, the changes. One line a caption, so all three stand on one baseline.
    {
        name: "phones",
        of: ["phone-board", "phone-review", "phone-changes"],
        selector: ".row",
        css: `
          .row { display: inline-flex; gap: 48px; padding: 44px 64px 34px; border-radius: 18px; background-size: cover; }
          .col { width: 256px; display: flex; flex-direction: column; align-items: center; gap: 22px; }
          .cap { font: 500 15px/1.3 "Public Sans"; white-space: nowrap; }`,
        html: async ({ raw }) => {
            const captions = [
                ["phone-board", "Every agent, by who needs you"],
                ["phone-review", "Its report, on its own branch"],
                ["phone-changes", "Every change, before it lands"],
            ];
            const columns = await Promise.all(
                captions.map(async ([name, caption]) => `<div class="col">${await phoneFrame({ raw, name, width: 256 })}<div class="cap">${caption}</div></div>`),
            );
            return `<div class="row" style="background-image:url('${await dusk(992, 720)}')">${columns.join("")}</div>`;
        },
    },
    framed("board"),
    framed("plan"),
    framed("review"),
    framed("usage"),
    framed("capabilities"),
    framed("automations"),
    ...DIAGRAMS.map((diagram) => ({ ...diagram, of: [] })),
];

/** Renders `scenes` from the photographs in `raw` (name to PNG) and hands each to `done` as a PNG. */
export const compose = async ({ scenes, raw, done }) => {
    if (scenes.length === 0) {
        return;
    }
    const browser = await chromium.launch({ headless: true, channel: "chromium" });
    try {
        const page = await browser.newPage({ deviceScaleFactor: 2, viewport: { width: 1400, height: 900 } });
        for (const scene of scenes) {
            await page.setContent(`<!doctype html><meta charset="utf-8"><style>${BASE_CSS}${scene.css}</style>${await scene.html({ raw })}`);
            await page.evaluate(async () => {
                await document.fonts.ready;
                await Promise.all([...document.images].map((image) => image.decode()));
            });
            const image = await page.locator(scene.selector).first().screenshot({ omitBackground: true });
            await done(scene, scene.resize === undefined ? image : await sharp(image).resize(scene.resize).png().toBuffer());
        }
    } finally {
        await browser.close();
    }
};
