import { access } from "node:fs/promises";
import type { Browser, Page } from "playwright";

// The sandbox's own headless Chromium, shared by everything the daemon lays a page out for: the check of a page an agent
// is about to show (page-check.ts) and the picture of a page it left (picture/page-picture.ts).

// Kept warm between uses, so iterating on a page costs a render rather than a launch each time.
const IDLE_CLOSE_MS = 90_000;
// Each use opens its own context; more at once mostly costs memory.
const MAX_AT_ONCE = 2;

let browser: Promise<Browser | undefined> | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let running = 0;
const queue: (() => void)[] = [];

// Launched on the first use and closed after a quiet spell; undefined where the image has none.
const browserOf = (): Promise<Browser | undefined> => {
    if (browser === undefined) {
        browser = (async () => {
            const { chromium } = await import("playwright").catch(() => ({ chromium: undefined }));
            if (chromium === undefined) {
                return undefined;
            }
            await access(chromium.executablePath());
            const launched = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
            launched.on("disconnected", () => {
                browser = undefined;
            });
            return launched;
        })().catch(() => {
            browser = undefined;
            return undefined;
        });
    }
    return browser;
};

const keepWarm = (): void => {
    if (idle !== undefined) {
        clearTimeout(idle);
    }
    idle = setTimeout(() => {
        idle = undefined;
        if (running > 0) {
            return;
        }
        const closing = browser;
        browser = undefined;
        // an idle browser that fails to close is already gone or going; nothing waits on it.
        void closing?.then((open) => open?.close()).catch(() => undefined);
    }, IDLE_CLOSE_MS);
    idle.unref?.();
};

const slot = async (): Promise<() => void> => {
    if (running >= MAX_AT_ONCE) {
        await new Promise<void>((resolve) => queue.push(resolve));
    }
    running += 1;
    return () => {
        running -= 1;
        queue.shift()?.();
        keepWarm();
    };
};

/**
 * The tab, on an empty page rather than on about:blank. There a page in a sandboxed `srcdoc` frame, which is how pages are
 * laid out, ends the whole browser from Chromium 158 on (`has_site_` in site_instance_impl.cc; 159.0.8154, 2026-12-26).
 */
export const offBlank = async (tab: Page): Promise<Page> => {
    await tab.goto("data:text/html,");
    return tab;
};

/** Runs `use` with the browser once it is its turn; `use` is handed undefined where this sandbox has none. */
export const withPageBrowser = async <T>(use: (browser: Browser | undefined) => Promise<T>): Promise<T> => {
    const release = await slot();
    try {
        return await use(await browserOf());
    } finally {
        release();
    }
};
