import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { lotusPaths } from "../../../_site/site/scripts/lotus.mjs";
import { flashBanner, OVERLAY_LOOK } from "../src/page/overlay.ts";

// The three Chrome Web Store pictures, taken in a browser from what the extension really draws, in Sunset, the look the
// app and the site open in: slate and cream in front of the dusk the board's wallpaper is cut from.
// - popup-1280x800.png: the popup itself (preview.mjs), paired, with one request waiting.
// - banner-1280x800.png: intentic.dev/pricing as it stands today, the agent's own banner run in it. Needs the network.
// - promo-440x280.png: the small tile.
// pnpm --filter @intentic/webext build && node _devices/webext/scripts/render-store-assets.mjs

const here = import.meta.dirname;
const repo = join(here, "..", "..", "..");
const dist = join(here, "..", "dist");
const out = join(here, "..", "assets", "store");

// The site's own browser, which its screenshots are taken with: this package has no other use for one.
const { chromium } = createRequire(join(repo, "_site", "site", "package.json"))("playwright");

await import("./preview.mjs");

const lotus = lotusPaths();
if (lotus.length !== 7) {
    throw new Error(`expected the shared lotus to contain seven paths, found ${lotus.length}`);
}
const mark = (attributes) => `<svg ${attributes} viewBox="0 2.6 32 23.6" fill="#e07b27" aria-hidden="true">${lotus.join("")}</svg>`;

// Sunset's values, as static/look.css states them.
const SHARED = `
    <meta charset="utf-8" />
    <link rel="stylesheet" href="faces.css" />
    <style>
        html, body { margin: 0; height: 100%; overflow: hidden; }
        body { box-sizing: border-box; background: #04182f; color: #efe3cd; font: 300 16px/1.5 "Public Sans", system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
        .dusk { position: fixed; inset: 0; background: url("dusk.avif") var(--at, 50% 50%) / var(--size, cover) no-repeat; }
        .dusk::after { content: ""; position: absolute; inset: 0; background: var(--veil); }
        .pane { background: linear-gradient(180deg, #1b2130, #171c29); box-shadow: inset 0 1px 0 rgb(214 224 255 / 0.05), 0 2px 6px rgb(6 4 2 / 0.35), 0 28px 64px -20px rgb(6 4 2 / 0.85); }
    </style>`;

const popup = `<!doctype html>
<html lang="en">
    <head>${SHARED}
        <style>
            body {
                display: flex; align-items: center; justify-content: space-between; padding: 0 112px 0 96px;
                --veil: linear-gradient(90deg, rgb(7 10 24 / 0.86), rgb(7 10 24 / 0.72) 38%, rgb(7 10 24 / 0.1) 72%, rgb(7 10 24 / 0.2));
            }
            .words { position: relative; width: 440px; }
            .mark { display: block; width: 78px; margin: 0 0 28px; }
            h1 { margin: 0 0 22px; font-size: 52px; font-weight: 500; line-height: 1.1; letter-spacing: -0.03em; color: oklch(98% 0.003 65); }
            h1 i { font-style: normal; color: #e07b27; }
            p { margin: 0 0 14px; font-size: 19px; line-height: 1.5; color: #cfc0a8; text-wrap: pretty; }
            b { color: #efe3cd; font-weight: 500; }
            /* A fifth over life, so the shot can be read at the size the store lists it. */
            iframe { position: relative; flex: none; width: 380px; height: 560px; zoom: 1.2; border: 0; border-radius: 12px; box-shadow: 0 0 0 1px rgb(196 208 245 / 0.1), 0 2px 6px rgb(6 4 2 / 0.35), 0 28px 64px -20px rgb(6 4 2 / 0.85); }
        </style>
    </head>
    <body>
        <div class="dusk"></div>
        <div class="words">
            ${mark('class="mark"')}
            <h1>Your agent,<br />in your browser<i>.</i></h1>
            <p>It works on the sites <b>you allow</b> — one at a time, granted here, revoked in Chrome.</p>
            <p>It works in <b>a window of its own</b>, behind yours: every action is drawn on its page, and anything that spends money or deletes something asks you first.</p>
            <p>Pause it in one click.</p>
        </div>
        <iframe src="preview.html?tab=sites" title="The extension's popup"></iframe>
    </body>
</html>`;

const row = (on, width, second) => `
    <div class="row">
        <span class="dot" style="background: ${on ? "oklch(68% 0.062 148)" : "#a8977c"}"></span>
        <span class="lines"><i style="width: ${width}px"></i><i style="width: ${second}px"></i></span>
        <span class="switch${on ? " on" : ""}"></span>
    </div>`;
const promo = `<!doctype html>
<html lang="en">
    <head>${SHARED}
        <style>
            body { --at: 88% 78%; --size: 760px auto; --veil: linear-gradient(90deg, rgb(7 10 24 / 0.62), rgb(7 10 24 / 0.4) 50%, rgb(7 10 24 / 0.05)); }
            .mark { position: absolute; left: 34px; top: 72px; width: 172px; }
            .wire { position: absolute; left: 208px; top: 139px; width: 34px; height: 2px; background: rgb(214 224 255 / 0.7); }
            .wire::after { content: ""; position: absolute; left: 13px; top: -3px; width: 8px; height: 8px; border-radius: 50%; background: #e5c489; }
            .pane { position: absolute; left: 242px; top: 46px; box-sizing: border-box; width: 164px; height: 188px; padding: 16px 12px; border-radius: 14px; }
            .bar { display: flex; align-items: center; gap: 7px; height: 8px; margin: 0 4px 16px; }
            .bar b { width: 7px; height: 7px; border-radius: 50%; background: #e07b27; }
            .bar i { width: 84px; height: 4px; border-radius: 2px; background: rgb(183 166 141 / 0.5); }
            .row { display: flex; align-items: center; gap: 9px; height: 34px; margin-top: 8px; padding: 0 10px; border-radius: 9px; background: rgb(206 216 250 / 0.07); }
            .dot { width: 8px; height: 8px; border-radius: 50%; }
            .lines { display: grid; gap: 5px; flex: 1; }
            .lines i { height: 3px; border-radius: 2px; background: rgb(239 227 205 / 0.75); }
            .lines i + i { background: rgb(183 166 141 / 0.55); }
            .switch { position: relative; width: 24px; height: 14px; border-radius: 7px; background: color-mix(in oklab, #efe3cd 45%, #171c29); }
            .switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: 10px; height: 10px; border-radius: 50%; background: oklch(15.6% 0.02 267); }
            .switch.on { background: #c9a05c; }
            .switch.on::after { left: 12px; }
        </style>
    </head>
    <body>
        <div class="dusk"></div>
        ${mark('class="mark"')}
        <span class="wire"></span>
        <div class="pane"><div class="bar"><b></b><i></i></div>${row(true, 50, 34)}${row(true, 42, 54)}${row(false, 52, 38)}</div>
    </body>
</html>`;

// Pages drawn here, served beside dist/ under a name of their own; everything else goes to the network.
const STAGE = "http://stage.test";
const drawn = { "/popup.html": popup, "/promo.html": promo };
const browser = await chromium.launch();
mkdirSync(out, { recursive: true });

const take = async (name, url, width, height, settle) => {
    const context = await browser.newContext({ colorScheme: "dark", viewport: { width, height } });
    await context.route(`${STAGE}/**`, (route) => {
        const { pathname } = new URL(route.request().url());
        // The store pages by their own names; `popup.html` in dist/ is the extension's and opens as preview.html here.
        if (drawn[pathname] !== undefined) {
            return route.fulfill({ contentType: "text/html", body: drawn[pathname] });
        }
        return route.fulfill({
            path: pathname === "/dusk.avif" ? join(repo, "_editor/web/public/assets/wallpaper/dusk-lit-1600.avif") : join(dist, pathname),
        });
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    await settle?.(page);
    const png = await page.screenshot();
    await context.close();
    // The store takes these exact sizes, and refuses a picture with an alpha channel: colour type 2 is RGB without one.
    if (png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height || png[25] !== 2) {
        throw new Error(`${name} came out ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}, colour type ${png[25]}`);
    }
    writeFileSync(join(out, name), png);
    console.log(`${name}: ${png.length} bytes`);
};

try {
    await take("popup-1280x800.png", `${STAGE}/popup.html`, 1280, 800);
    await take("promo-440x280.png", `${STAGE}/promo.html`, 440, 280);
    // The words `click` announces (background/tools/page.ts), on the page that click opened.
    await take("banner-1280x800.png", "https://intentic.dev/pricing", 1280, 800, async (page) => {
        await page.evaluate(`(${flashBanner})('The agent clicked "Pricing"', ${JSON.stringify(OVERLAY_LOOK)})`);
        // Past its rise, well before it leaves.
        await page.waitForTimeout(600);
    });
} finally {
    await browser.close();
}
