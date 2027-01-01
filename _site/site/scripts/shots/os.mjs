// THE SCREEN OF INTENTIC OS, photographed for /os/: what stands under its tabs, 1600×860 of a 1600×900 screen. The tabs
// themselves are the page's own (OsScreen.astro), since there they are what the reader presses.
//
//   DEMO_URL=http://127.0.0.1:47146/demo pnpm -C _site/site shots:os     all of them
//   … shots:os os-home os-agents                                         those two
//
// The strip and the bar are the desktop app's own window (`vite.local.config.ts`, its stand-in for the system), and the
// sandbox in it is the demo. `os-site` is a page of Wikipedia as it is that day. The nightly pipeline runs this after shots.mjs;
// the three programs under the other tabs are programs.mjs's.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { chromium } from "playwright";
import sharp from "sharp";
import { settled } from "./camera.mjs";
import { LOOKS, pictureTime } from "./catalogue.mjs";
import { openDemo } from "./demo.mjs";
import { keep } from "./keep.mjs";

const REPO = repoRoot(import.meta.url);
const OUT = join(REPO, "_site/site/src/assets/product/sunset");
const PORT = 47_151;
const SCREEN = { width: 1600, height: 900 };
const SCALE = 1.5;
const TABS = 40;
const BAR = 44;
const ARTICLE = "https://en.wikipedia.org/wiki/Nymphaea";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The desktop app's window with its stand-in for the system, at WINDOW_URL or started here. */
const openWindow = async () => {
    const given = process.env.WINDOW_URL?.replace(/\/$/u, "");
    if (given) {
        return { url: given, stop: () => {} };
    }
    const args = ["-C", "_editor/desktop-app", "exec", "vite", "--config", "vite.local.config.ts", "--port", String(PORT), "--strictPort"];
    const server = spawn("pnpm", [...args, "--host", "127.0.0.1"], { cwd: REPO, stdio: ["ignore", "ignore", "inherit"], detached: true });
    const url = `http://127.0.0.1:${PORT}`;
    for (let second = 0; second < 90 && server.exitCode === null; second++) {
        if (
            await fetch(`${url}/files/`).then(
                ({ ok }) => ok,
                () => false,
            )
        ) {
            return { url, stop: () => process.kill(-server.pid) };
        }
        await wait(1_000);
    }
    throw new Error("the desktop app's window did not answer within 90 s");
};

const wear = ({ scheme, skin, wallpaper }) => {
    localStorage.setItem("ui-color-scheme", scheme);
    localStorage.setItem("ui-skin", skin);
    localStorage.setItem("ui-wallpaper", wallpaper);
    localStorage.setItem("ui-chat-tucked", "0");
    localStorage.setItem("ui-chat-width", "460");
    // The demo as the site's other pictures take it: quiet, and with its recording already run.
    sessionStorage.setItem("intentic.demo.quiet", "[]");
    sessionStorage.setItem("intentic.demo.run", "at-once");
    sessionStorage.setItem("intentic.demo.mode", "showcase");
};

const browser = await chromium.launch({ headless: true, channel: "chromium" });
// Nobody looks at a night's pictures before they are on the page: the clock stands still, so that unchanged code is the same
// picture, and a page that broke is no picture (`broke`, read when one has been taken).
const broke = new WeakMap();
const steady = async (context) => {
    await context.clock.setFixedTime(pictureTime());
    const page = await context.newPage();
    broke.set(page, []);
    page.on("pageerror", (error) => broke.get(page).push(error.message.split("\n")[0]));
    return page;
};
const taken = async (page, on = page, options = {}) => {
    const image = await on.screenshot(options);
    await page.context().close();
    if (broke.get(page).length > 0) {
        throw new Error(`an error on the page: ${broke.get(page).join("; ")}`);
    }
    return image;
};
const pageOf = async ({ height = SCREEN.height, scale = SCALE, dressed = true } = {}) => {
    const context = await browser.newContext({
        viewport: { width: SCREEN.width, height },
        deviceScaleFactor: scale,
        colorScheme: "dark",
        reducedMotion: "reduce",
        locale: "en-US",
        timezoneId: "UTC",
    });
    if (dressed) {
        await context.addInitScript(wear, LOOKS.sunset);
    }
    return steady(context);
};

const SHELL = "__TAURI_INTERNALS__";

/** The window with `tab` in front, as its system would tell it, or its sandbox's own, saying `says` of itself. */
const windowOn = async (origin, tab, options, says = {}) => {
    const page = await pageOf(options);
    await page.goto(`${origin}/files/browser?os&boxes=3&apps=8&room=failed`);
    await page.waitForFunction((shell) => window[shell] !== undefined, SHELL);
    await wait(4_000);
    await page.evaluate(
        async ([front, shell, change]) => {
            const { invoke } = window[shell];
            const said = await invoke("browser_state");
            const own = said.tabs.find((each) => each.drawn === "editor");
            Object.assign(own, change);
            const tabs = front === undefined ? said.tabs : [...said.tabs, { id: 101, loading: false, back: true, forward: false, ...front }];
            const active = front === undefined ? own.id : 101;
            await invoke("plugin:event|emit", { event: "browser://state", payload: { ...said, tabs, active, laid: [active] } });
        },
        [tab, SHELL, says],
    );
    await wait(700);
    await page.evaluate(() => document.activeElement?.blur());
    return page;
};

const BAR_CLIP = { x: 0, y: TABS, width: SCREEN.width, height: BAR };
const under = async (bar, body) =>
    sharp({ create: { width: SCREEN.width * SCALE, height: (SCREEN.height - TABS) * SCALE, channels: 3, background: "#000000" } })
        .composite([
            { input: bar, left: 0, top: 0 },
            { input: body, left: 0, top: BAR * SCALE },
        ])
        .png()
        .toBuffer();

/** The bar over the demo sandbox's tab, which is on its board unless `says` is of another page. */
const shopBar = async (origin, says) => {
    const page = await windowOn(origin, undefined, undefined, says);
    await page.evaluate(() => {
        const words = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (words.nextNode()) {
            words.currentNode.data = words.currentNode.data.replace(/Bright Harbor|Quiet Meadow/u, "acme-shop");
        }
    });
    return taken(page, page, { clip: BAR_CLIP });
};

// What the board's page puts on the bar is not over its devices, where the search over everything is in the middle (web, shell/browserBar.ts).
const DEVICES = {
    title: "Devices",
    bar: [
        { id: "search", icon: "search", label: "Search", centre: true },
        { id: "settings", icon: "sliders-h", label: "Settings" },
    ],
};

const pictures = {
    // The home screen: what a new tab is, and what the PC starts on.
    "os-home": async ({ demo, origin }) => {
        const page = await pageOf();
        await page.goto(`${origin}/files/browser?os&boxes=1&apps=8&room=${encodeURIComponent(`${demo}/s/demo/floating/assistant`)}`);
        await page.frameLocator("iframe").getByPlaceholder("What do you need done?").first().waitFor({ timeout: 60_000 });
        await settled(await (await page.locator("iframe").first().elementHandle()).contentFrame());
        await wait(2_000);
        return taken(page, page, { clip: { x: 0, y: TABS, width: SCREEN.width, height: SCREEN.height - TABS } });
    },
    // A sandbox in its tab. Its page draws no header there: the bar has what it would say (barControls.ts).
    "os-agents": async ({ demo, origin }) => {
        const board = async () => {
            const page = await pageOf({ height: SCREEN.height - TABS - BAR });
            await page.addInitScript(() => {
                window.__INTENTIC_DESKTOP__ = { inBrowser: true, pageBar: true, pageControls: true, os: "linux" };
            });
            await page.goto(`${demo}/s/demo/agents/cnv_checkout_stripe`);
            await page.getByRole("button", { name: "Keep planning" }).first().waitFor({ timeout: 60_000 });
            await page.goto(`${demo}/s/demo/agents`);
            await page.getByText("Attention").first().waitFor({ timeout: 60_000 });
            await settled(page);
            return taken(page);
        };
        return under(...(await Promise.all([shopBar(origin), board()])));
    },
    // Another computer's screen in the sandbox's tab: the demo's Windows PC, as its stream is drawn. The chat is in a window of
    // its own, or it would be over that PC's taskbar.
    "os-other-pc": async ({ demo, origin }) => {
        const screen = async () => {
            const page = await pageOf({ height: SCREEN.height - TABS - BAR });
            await page.addInitScript(() => {
                window.__INTENTIC_DESKTOP__ = { inBrowser: true, pageBar: true, pageControls: true, os: "linux" };
                sessionStorage.setItem("intentic.demo.mode", "minimal");
            });
            const chat = await page.context().newPage();
            await chat.goto(`${demo}/s/demo/floating/chat`);
            await settled(chat);
            await page.goto(`${demo}/s/demo/devices?device=ada-pc&screen=ada-pc`);
            await page.getByText("Watching").first().waitFor({ timeout: 60_000 });
            await settled(page);
            // The first pictures of a stream are its blurred ones.
            await wait(3_000);
            return taken(page);
        };
        return under(...(await Promise.all([shopBar(origin, DEVICES), screen()])));
    },
    // A website, in the dark as the bar's own button asks sites to be.
    "os-site": async ({ origin }) => {
        const bar = async () => {
            const page = await windowOn(origin, { url: ARTICLE, title: "Nymphaea", readable: true });
            return taken(page, page, { clip: BAR_CLIP });
        };
        const site = async () => {
            const page = await pageOf({ height: SCREEN.height - TABS - BAR, dressed: false });
            const answer = await page.goto(ARTICLE, { waitUntil: "load" });
            if (!answer.ok()) {
                throw new Error(`${ARTICLE} answered ${answer.status()}`);
            }
            await page.addStyleTag({ content: "#siteNotice, #centralNotice, .vector-column-end, .mw-indicators { display: none !important }" });
            await page.evaluate(() => {
                const root = document.documentElement.classList;
                root.remove("skin-theme-clientpref-day", "skin-theme-clientpref-os");
                root.add("skin-theme-clientpref-night");
            });
            await wait(2_000);
            await page.evaluate(() => {
                document.activeElement?.blur();
                scrollTo(0, 0);
            });
            return taken(page);
        };
        return under(...(await Promise.all([bar(), site()])));
    },
    // The same board on a phone, which is how the PC is reached by whoever has left it.
    "os-phone": async ({ demo }) => {
        const context = await browser.newContext({
            viewport: { width: 390, height: 780 },
            deviceScaleFactor: 3,
            colorScheme: "dark",
            isMobile: true,
            hasTouch: true,
            reducedMotion: "reduce",
            locale: "en-US",
            timezoneId: "UTC",
        });
        await context.addInitScript(wear, LOOKS.sunset);
        const page = await steady(context);
        await page.goto(`${demo}/s/demo/agents`);
        await page.getByText("Attention").first().waitFor({ timeout: 60_000 });
        await settled(page);
        return taken(page);
    },
    // What agents may do on each site: the bar's own panel, opened.
    "os-agent-access": async ({ origin }) => {
        const page = await windowOn(origin, { url: ARTICLE, title: "Nymphaea", readable: true }, { scale: 2 });
        await page.getByRole("button", { name: "Agents", exact: true }).click();
        const panel = page
            .getByText("Read and act")
            .first()
            .locator("xpath=ancestor::*[contains(@class,'ui-overlay') or @popover or @role='dialog'][1]");
        await panel.waitFor();
        await wait(700);
        return taken(page, panel);
    },
};

const asked = process.argv.slice(2);
const names = asked.length === 0 ? Object.keys(pictures) : asked;
const strange = names.filter((name) => pictures[name] === undefined);
if (strange.length > 0) {
    console.error(`No picture ${strange.join(", ")} (there are ${Object.keys(pictures).join(", ")})`);
    process.exit(2);
}
const [demo, desk] = await Promise.all([openDemo(), openWindow()]);
try {
    await Promise.all(
        names.map(async (name) => {
            const take = () => pictures[name]({ demo: demo.url, origin: desk.url });
            try {
                const image = await take().catch(take);
                console.log(`  ${(await keep(image, join(OUT, `${name}.webp`))) ? "wrote" : "same "} ${name}`);
            } catch (error) {
                // The others still go; this one keeps the picture it has.
                process.exitCode = 1;
                console.error(`  FAILED ${name}: ${error instanceof Error ? error.message : error}`);
            }
        }),
    );
} finally {
    await browser.close();
    demo.stop();
    desk.stop();
}
