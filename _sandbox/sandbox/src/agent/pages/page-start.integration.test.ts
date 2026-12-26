import { existsSync } from "node:fs";
import { requires } from "@intentic/testing/requires";
import { PAGE_FALLBACK_THEMES, sealedPage, sizedFirst } from "@intentic/sandbox-contract/text/pages";
import type { Browser } from "playwright";
import { offBlank } from "./page-browser.js";

/* How a page starts, in a real Chromium: its first script finds itself at the width it is drawn at, on the screen or
   thousands of pixels off it, since the chat draws its pages before the reader reaches them (the editor's pageAhead.ts).
   Several open at once, which is when a frame knew its window's width while every box in it still measured 0. */

const playwright = await import("playwright").catch(() => undefined);
const chromium = requires(playwright !== undefined && existsSync(playwright.chromium.executablePath()), "Playwright's Chromium", {
    absentOnCi: "no CI job that runs the daemon's suites installs the browser pack; the sandbox image carries it",
});

const FRAMES = 12;
const WIDTH = 600;
// Each page says how wide its first box is, as its own first script measures it.
const PAGE = sizedFirst(
    sealedPage(
        `<!doctype html><html><head></head><body><div id="box">chart</div><script>parent.postMessage({width:document.getElementById("box").getBoundingClientRect().width},"*");</script></body></html>`,
        PAGE_FALLBACK_THEMES.dark,
    ),
);

describe.skipIf(!chromium.runs)(chromium.title("a page starts at the size it is drawn at"), () => {
    let browser: Browser;
    beforeAll(async () => {
        browser = await playwright!.chromium.launch({ headless: true, executablePath: playwright!.chromium.executablePath() });
    });
    afterAll(async () => {
        await browser?.close();
    });

    it.each([
        ["on the screen", 0],
        ["far above what the chat shows", 8000],
    ])("%s", async (_where, below) => {
        const page = await offBlank(await browser.newPage({ viewport: { width: 800, height: 600 } }));
        await page.setContent(
            `<!doctype html><body style="margin:0"><div id="chat" style="height:600px;overflow-y:auto"><div id="pages"></div><div style="height:${below}px"></div></div>`,
        );
        const widths = await page.evaluate(
            async ({ html, count, width }) => {
                const chat = document.getElementById(`chat`)!;
                chat.scrollTop = chat.scrollHeight;
                const said: number[] = [];
                const all = new Promise<void>((resolve) => {
                    addEventListener(`message`, (event) => {
                        if (typeof event.data?.width === `number`) {
                            said.push(event.data.width);
                            if (said.length === count) {
                                resolve();
                            }
                        }
                    });
                });
                for (let at = 0; at < count; at += 1) {
                    const frame = document.createElement(`iframe`);
                    frame.setAttribute(`sandbox`, `allow-scripts allow-forms`);
                    frame.style.cssText = `display:block;border:0;height:40px;width:${width}px`;
                    frame.srcdoc = html;
                    document.getElementById(`pages`)!.append(frame);
                }
                await all;
                return said;
            },
            { html: PAGE, count: FRAMES, width: WIDTH },
        );
        expect(widths).toEqual(Array.from({ length: FRAMES }, () => WIDTH));
        await page.close();
    });
});
