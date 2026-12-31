// Takes one picture of the demo, and refuses one a reader should not see: another look than the one asked for, a page
// still loading, an error, text the layout cut off. Nobody looks at the nightly's pictures before they are published, so
// what a person would send back has to be caught here.
import { chromium } from "playwright";
import { LOOKS, pictureTime } from "./catalogue.mjs";

/** Pages open at once: past this they only share the demo server's one thread. */
const WORKERS = 3;
// A cold page is some 3,400 modules; a busy machine takes most of a minute over them.
const LOAD_MS = 120_000;
const SEEN_MS = 30_000;
// Air kept round an element that is a picture of its own, and over the one a window ends above.
const GUTTER = 14;

// Demo chrome, and what a capture freezes mid-gesture: a tooltip, the parked chat's pill, a scrollbar.
const NEVER = `#demo-switcher, .ui-tooltip, .chat-quick-seat { display: none !important; }
* { scrollbar-width: none !important; caret-color: transparent !important; }
*::-webkit-scrollbar { display: none !important; }`;
// Marks that say nothing in a still and cost it its calm: counts on the rail, the plan limits in the board's corner, the
// folded chat's tab lying over the cards.
const CALM = `.icon-rail-mark, .board-plate, .side-bookmark { display: none !important; }`;

/** What the app reads before it boots: the look, the shot's layout, the recording and the extensions on its rail. */
const prepare = (context, shot, look) =>
    context.addInitScript(
        ({ stored, session, css }) => {
            Object.entries(stored).forEach(([key, value]) => localStorage.setItem(key, value));
            Object.entries(session).forEach(([key, value]) => sessionStorage.setItem(key, value));
            document.addEventListener(
                "DOMContentLoaded",
                () => {
                    const style = document.createElement("style");
                    style.textContent = css;
                    document.head.append(style);
                },
                { once: true },
            );
        },
        {
            stored: { "ui-color-scheme": look.scheme, "ui-skin": look.skin, "ui-wallpaper": look.wallpaper, ...shot.storage },
            session: {
                "intentic.demo.mode": shot.mode ?? "showcase",
                "intentic.demo.quiet": "[]",
                "intentic.demo.run": "at-once",
                ...(shot.asLive === true ? {} : { "intentic.demo.extensions": JSON.stringify(shot.extensions ?? []) }),
            },
            css: shot.asLive === true ? NEVER : `${NEVER}\n${CALM}`,
        },
    );

/** Resolves once the page, or a frame of one, says it is done (the editor's own word for it, _editor/web/src/shell/agentPage.ts). */
export const settled = async (page) => {
    await page.waitForFunction(() => window.intenticPage !== undefined, undefined, { timeout: LOAD_MS });
    // Its own patience is for a warm server; the first pages of a cold one wait for each module to be built.
    const { waitingOn } = await page.evaluate((patience) => window.intenticPage.settled(patience), LOAD_MS);
    if (waitingOn.length > 0) {
        throw new Error(`still waiting for ${waitingOn.join(", ")}`);
    }
};

const open = async (page, url) => {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: LOAD_MS });
    await settled(page);
};

/** What is wrong with the page as it stands, in words; empty when it may be photographed. */
const faults = (page, look) =>
    page.evaluate(async ({ scheme, skin }) => {
        const root = document.documentElement;
        const worn = { mode: root.getAttribute("data-mode"), skin: root.getAttribute("data-skin") ?? "none" };
        const found = [];
        if (worn.mode !== scheme || worn.skin !== skin) {
            found.push(`it wears ${worn.mode}/${worn.skin}, not ${scheme}/${skin}`);
        }
        // Pictures set in CSS, the wallpaper above all, are not among what a page says it waits for.
        const painted = [...document.querySelectorAll("*")].flatMap((element) =>
            [...getComputedStyle(element).backgroundImage.matchAll(/url\("((?!data:)[^"]+)"\)/gu)].map((match) => match[1]),
        );
        await Promise.all(
            [...new Set(painted)].map(async (src) => {
                const image = new Image();
                image.src = src;
                await image.decode().catch(() => found.push(`the picture ${src} did not load`));
            }),
        );
        const { cut, outside } = window.intenticPage.facts();
        const say = (each) => (typeof each === "string" ? each : JSON.stringify(each));
        return [...found, ...cut.map((each) => `cut off: ${say(each)}`), ...outside.map((each) => `outside the window: ${say(each)}`)];
    }, look);

/**
 * The part of the window a shot keeps, measured on the page as it is today: a crop typed in pixels goes through the middle
 * of something the first time the page above it grows, and nobody is there to see it.
 */
const clipOf = async (page, { region, above, viewport }) => {
    const box = async (selector) => {
        const found = await page.locator(selector).last().boundingBox();
        if (found === null) {
            throw new Error(`nothing on the page matches ${selector}`);
        }
        return found;
    };
    if (region !== undefined) {
        const { x, y, width, height } = await box(region);
        return { x: x - GUTTER, y: y - GUTTER, width: width + 2 * GUTTER, height: height + 2 * GUTTER };
    }
    return { x: 0, y: 0, width: viewport.width, height: (await box(above)).y - GUTTER };
};

const photograph = async (browser, demoUrl, shot, lookName) => {
    const look = LOOKS[lookName];
    const context = await browser.newContext({
        viewport: shot.viewport,
        deviceScaleFactor: shot.scale ?? (shot.phone === true ? 3 : 2),
        colorScheme: look.scheme,
        isMobile: shot.phone === true,
        hasTouch: shot.phone === true,
        reducedMotion: "reduce",
        timezoneId: "UTC",
        locale: "en-US",
    });
    try {
        await context.clock.setFixedTime(pictureTime());
        await prepare(context, shot, look);
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", (error) => errors.push(`an error on the page: ${error.message.split("\n")[0]}`));
        if (shot.openFirst !== undefined) {
            await open(page, `${demoUrl}${shot.openFirst}`);
        }
        await open(page, `${demoUrl}${shot.path}`);
        for (const target of shot.click ?? []) {
            await page.click(target, { timeout: SEEN_MS });
            await settled(page);
        }
        for (const target of shot.waitFor) {
            await page.locator(target).first().waitFor({ timeout: SEEN_MS });
        }
        await page.mouse.move(-1, -1);
        await page.evaluate(() => document.activeElement?.blur?.());
        await settled(page);
        const wrong = [...errors, ...(await faults(page, look))];
        if (wrong.length > 0) {
            throw new Error(wrong.join("; "));
        }
        const clip = shot.region === undefined && shot.above === undefined ? {} : { clip: await clipOf(page, shot) };
        return await page.screenshot({ animations: "disabled", ...clip });
    } finally {
        await context.close();
    }
};

/**
 * Photographs every `{ shot, look }`, a few at a time, each tried twice. Hands `done` the picture or the error of each: one
 * page that broke leaves the others their pictures.
 */
export const takeAll = async ({ demoUrl, wanted, done }) => {
    const browser = await chromium.launch({ headless: true, channel: "chromium" });
    const queue = [...wanted];
    const work = async () => {
        for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
            const { shot, look } = next;
            const picture = await photograph(browser, demoUrl, shot, look)
                .catch(() => photograph(browser, demoUrl, shot, look))
                .catch((error) => error);
            await done({ ...next, ...(picture instanceof Error ? { error: picture } : { png: picture }) });
        }
    };
    try {
        await Promise.all(Array.from({ length: Math.min(WORKERS, wanted.length) }, work));
    } finally {
        await browser.close();
    }
};
