import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pollUntil } from "@intentic/base/async";
import { requires } from "@intentic/testing/requires";
import type { BrowserContext, Page } from "playwright";
import sharp from "sharp";
import { castdBinary, castdOf, configureCastd } from "../media/castd.js";
import { ensureMediaKey } from "../media/media-token.js";
import { CHROMIUM_WINDOW_ARGS, displayOf, ensureDisplay, releaseDisplay } from "./display.js";
import { type LiveView, startLiveView } from "./live-view.js";

// A live view on a real display: Chromium headed on Xvfb, castd serving it, the daemon's own view over a fake socket.
// What it pins is what no unit can: that the tab in front is the one followed, that a phone is the device's screen to the
// pixel and comes off whole, and that what a person points at is cut from castd's picture where they pointed. The media
// socket itself is castd.integration.test.ts's.

const playwright = await import("playwright").catch(() => undefined);
const machine = requires(
    playwright !== undefined && existsSync(playwright.chromium.executablePath()) && existsSync("/usr/bin/Xvfb") && castdBinary() !== undefined,
    "Xvfb, Chromium and a castd build",
    { absentOnCi: "no CI job that runs the daemon's suites installs the browser pack or builds castd; the sandbox image carries both" },
);

const KEY = `live-view-test-${process.pid}`;
// Bounds on waits for a real Chromium and a real encoder on a shared machine; none is a latency claim.
const SLOW = { intervalMs: 50, timeoutMs: 30_000 };

let dir = "";

beforeAll(() => {
    // A cast directory of the test's own, never the sandbox's.
    dir = mkdtempSync(join(tmpdir(), "live-view-"));
    configureCastd({ dir, mediaKey: () => ensureMediaKey(dir), startMs: 20_000, recordDir: join(dir, "recordings") });
});

afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
});

// Runs `check` over a fresh Chromium on a display of its own and a view of it, all ended however it goes. The window has
// no reader of its own, so the view asks its DevTools endpoint which tab is in front.
const withView = async (check: (context: BrowserContext, open: () => Promise<LiveView>) => Promise<void>): Promise<void> => {
    if (playwright === undefined) {
        throw new Error("playwright is not installed");
    }
    const display = await ensureDisplay(KEY);
    const profile = mkdtempSync(join(tmpdir(), "live-view-profile-"));
    const context = await playwright.chromium.launchPersistentContext(profile, {
        executablePath: playwright.chromium.executablePath(),
        headless: false,
        viewport: null,
        env: { ...process.env, DISPLAY: display.name },
        args: ["--no-sandbox", "--disable-dev-shm-usage", "--remote-debugging-port=0", ...CHROMIUM_WINDOW_ARGS],
    });
    // The port --remote-debugging-port=0 took, on the first line of the file Chromium writes it to.
    const portFile = join(profile, "DevToolsActivePort");
    await pollUntil(() => existsSync(portFile) && readFileSync(portFile, "utf8").includes("\n"), SLOW);
    const endpoint = `http://127.0.0.1:${readFileSync(portFile, "utf8").split("\n")[0] ?? ""}`;
    const views: LiveView[] = [];
    try {
        await check(context, async () => {
            const view = await startLiveView(context, KEY, displayOf(KEY), { send: () => undefined }, { endpoint });
            if ("refusal" in view) {
                throw new Error(view.refusal);
            }
            views.push(view);
            return view;
        });
    } finally {
        await Promise.all(views.map((view) => view.stop()));
        await context.close().catch(() => undefined);
        releaseDisplay(KEY);
        rmSync(profile, { recursive: true, force: true });
    }
};

/* Several tabs in one window. Every page Playwright attaches to reports itself visible, so a view that asked the pages
   which was in front always answered the newest: within a second of the owner picking an older tab, the view went back
   to the newest one (x.com over google.com, 2026-10-08). The tab in front is read off Chromium's own DevTools list
   instead (front-tab.ts). */
test.skipIf(!machine.runs)(
    machine.title("a picked tab stays the one shown, one switched to or closed behind its back is followed, and the chrome's verbs reach it"),
    () =>
        withView(async (context, open) => {
            const older = context.pages()[0] ?? (await context.newPage());
            await older.goto("data:text/html,<title>older</title>older");
            const newer = await context.newPage();
            await newer.goto("data:text/html,<title>newer</title>newer");
            const view = await open();
            // The newest tab is the one Chromium shows, and so the one the view starts on.
            expect(await pollUntil(() => view.page() === newer, SLOW)).toBe(true);

            // Picked: it stays picked across the follow loop's next asks, a second apart.
            await view.bind(older);
            expect(await pollUntil(() => view.page() !== older, { intervalMs: 50, timeoutMs: 2_500 })).toBe(false);

            // An agent's own tab switch, which the view hears nothing of.
            await newer.bringToFront();
            expect(await pollUntil(() => view.page() === newer, SLOW)).toBe(true);

            // The tab in front closing leaves the one Chromium shows next.
            await newer.close();
            expect(await pollUntil(() => view.page() === older, SLOW)).toBe(true);

            await view.input({ type: "newTab", url: "data:text/html,<title>two</title>two" });
            expect(await pollUntil(() => view.page()?.url().includes("two") === true, SLOW)).toBe(true);
            await view.input({ type: "navigate", url: "data:text/html,<title>three</title>three" });
            expect(await pollUntil(() => view.page()?.url().includes("three") === true, SLOW)).toBe(true);
        }),
    120_000,
);

const PHONE = { width: 390, height: 844, mobile: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148" } as const;

interface Seen {
    readonly width: number;
    readonly height: number;
    readonly touch: number;
    readonly agent: string;
}

const seen = (page: Page): Promise<Seen> =>
    page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight, touch: navigator.maxTouchPoints, agent: navigator.userAgent }));

const screenSize = async (): Promise<string> => {
    const geometry = await castdOf(KEY)?.control.geometry();
    return `${geometry?.width}x${geometry?.height}`;
};

const pinnedAt = async (): Promise<string | undefined> => {
    const pinned = (await castdOf(KEY)?.control.geometry())?.pinned;
    return pinned === undefined || pinned === null ? undefined : `${pinned.width}x${pinned.height}`;
};

test.skipIf(!machine.runs)(
    machine.title("a phone is the device's screen alone, one device replaces another whole, and it comes off when asked or when the view stops"),
    () =>
        withView(async (context, open) => {
            const page = context.pages()[0] ?? (await context.newPage());
            // A marked square in the device's bottom right corner: only there if the picture is the device's screen to the pixel.
            await page.goto(
                `data:text/html,${encodeURIComponent("<meta name=viewport content='width=device-width,initial-scale=1'><body style='margin:0;background:#fff'><div style='position:fixed;right:0;bottom:0;width:20px;height:20px;background:#00f'></div>")}`,
            );
            const view = await open();
            // Held at the window's default box until a viewer asks for its own (cast-window.ts).
            expect(await pollUntil(async () => (await seen(page)).width === 1280 && (await screenSize()) === "1280x880", SLOW)).toBe(true);
            const desktop = await seen(page);
            expect([desktop.height, desktop.touch]).toEqual([880, 0]);

            await view.input({ type: "emulate", device: PHONE });
            expect(await pollUntil(async () => (await screenSize()) === "390x844", SLOW)).toBe(true);
            expect(await pinnedAt()).toBe("390x844");
            expect(await seen(page)).toEqual({ width: 390, height: 844, touch: 5, agent: PHONE.userAgent });
            const corner = async (): Promise<number[]> => {
                const still = await view.capture({ x: 370, y: 824, width: 20, height: 20 }, { width: 390, height: 844 });
                const { data, info } = await sharp(still?.bytes).raw().toBuffer({ resolveWithObject: true });
                const middle = (info.width * Math.floor(info.height / 2) + Math.floor(info.width / 2)) * info.channels;
                return [info.width, info.height, data[middle] ?? -1, data[middle + 2] ?? -1];
            };
            expect(
                await pollUntil(async () => {
                    const [width, height, red = 255, blue = 0] = await corner();
                    return width === 20 && height === 20 && red < 40 && blue > 215;
                }, SLOW),
            ).toBe(true);

            // Anything but an emulate of the right shape is dropped: as the route reads it, parsed off the socket unchecked.
            const malformed: Parameters<LiveView["input"]>[0] = JSON.parse(`{"type":"emulate","device":{"width":"wide","height":10,"mobile":true}}`);
            await view.input(malformed);
            expect((await seen(page)).width).toBe(390);

            // Off: the page is the browser's own again and the screen the viewers' to size (none has a box here, so it stays).
            await view.input({ type: "emulate" });
            expect(await seen(page)).toMatchObject({ touch: 0, agent: desktop.agent });
            expect(await pinnedAt()).toBeUndefined();

            // A second device replaces the first whole, the user agent with it.
            await view.input({ type: "emulate", device: PHONE });
            await view.input({ type: "emulate", device: { width: 412, height: 914, mobile: true } });
            expect(await seen(page)).toEqual({ width: 412, height: 914, touch: 5, agent: desktop.agent });
            // The socket goes: the agent's next look finds the browser as it was.
            await view.stop();
            expect(await seen(page)).toMatchObject({ touch: 0, agent: desktop.agent });
            expect(await pinnedAt()).toBeUndefined();
        }),
    120_000,
);

// Read back by the daemon, since the clipboard it goes to is the sandbox's and not the person's. Two hiding places: a
// focused field, which window.getSelection() does not see, and an embedded frame, the ordinary case for a sign-in.
test.skipIf(!machine.runs)(
    machine.title("the selection is read out of a field, off the page's prose, and out of an embedded frame"),
    () =>
        withView(async (context, open) => {
            const page = context.pages()[0] ?? (await context.newPage());
            await page.goto(`data:text/html,${encodeURIComponent(`<input id="code" value="one-time 314159"><p id="prose">page prose</p><iframe srcdoc="<p>framed prose</p>"></iframe>`)}`);
            const view = await open();
            expect(await pollUntil(() => view.page() === page, SLOW)).toBe(true);
            expect(await view.selection()).toBe("");
            await page.evaluate(() => {
                const field = document.querySelector<HTMLInputElement>("#code");
                field?.focus();
                field?.setSelectionRange("one-time ".length, field.value.length);
            });
            expect(await view.selection()).toBe("314159");
            await page.evaluate(() => {
                document.querySelector<HTMLInputElement>("#code")?.blur();
                getSelection()?.selectAllChildren(document.querySelector("#prose") ?? document.body);
            });
            expect(await view.selection()).toBe("page prose");
            await page.evaluate(() => getSelection()?.removeAllRanges());
            await page.frames().at(-1)?.evaluate(() => getSelection()?.selectAllChildren(document.body));
            expect((await view.selection()).trim()).toBe("framed prose");
        }),
    120_000,
);
