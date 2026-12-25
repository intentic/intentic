import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { requires } from "@intentic/testing/requires";
import type { Browser, BrowserContext, Page } from "playwright";
import { openingPage } from "./page-paint.js";

// When a sign-in window is told its page is there to see: at the site's first content, not at the answer to its request.

const playwright = await import("playwright").catch(() => undefined);
const chromium = requires(
    playwright !== undefined && existsSync(playwright.chromium.executablePath()),
    "Playwright's Chromium (playwright install chromium)",
    { absentOnCi: "no CI job that runs the daemon's suites installs the browser pack; the sandbox image carries it" },
);

// The page answers at once and draws nothing until told to, as a site rendered by its own script does.
const LATE = "<html><body><script>window.draw = () => { document.body.textContent = 'Sign in'; };</script></body></html>";
// Longer than any test here runs: what is said before it was said by the page.
const NEVER_MS = 600_000;

let server: Server | undefined;
let origin = "";
let browser: Browser | undefined;

beforeAll(async () => {
    if (playwright === undefined || !chromium.runs) {
        return;
    }
    const site = createServer((_request, response) => {
        response.setHeader("content-type", "text/html");
        response.end(LATE);
    });
    await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
    server = site;
    // SAFETY: a server listening on a TCP port answers its address as an AddressInfo.
    origin = `http://127.0.0.1:${String((site.address() as AddressInfo).port)}`;
    browser = await playwright.chromium.launch({ executablePath: playwright.chromium.executablePath(), args: ["--no-sandbox"] });
});

afterAll(async () => {
    await browser?.close();
    server?.close();
});

// A fresh tab about to be sent somewhere, what its window has been told so far, and the moment it is told `opened`.
const windowOn = async (patienceMs: number, before?: (page: Page) => Promise<void>) => {
    const context: BrowserContext = await browser!.newContext();
    const page = await context.newPage();
    await before?.(page);
    const said: string[] = [];
    const warned: string[] = [];
    const { promise: opened, resolve } = Promise.withResolvers<void>();
    const logger = { warn: (_fields: unknown, message?: string) => void warned.push(message ?? "") };
    const load = await openingPage(
        context,
        page,
        logger,
        ({ type }) => {
            said.push(type);
            if (type === "opened") {
                resolve();
            }
        },
        patienceMs,
    );
    return { context, page, said, warned, opened, load };
};

test.skipIf(!chromium.runs)(chromium.title("a page is opened once it has drawn something, not once it has answered"), async () => {
    const { context, page, said, warned, opened, load } = await windowOn(NEVER_MS);
    expect(said).toEqual(["opening"]);

    await load(origin);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(said).toEqual(["opening"]);

    await page.evaluate(() => (window as unknown as { draw: () => void }).draw());
    await opened;
    expect(said).toEqual(["opening", "opened"]);
    expect(warned).toEqual([]);
    await context.close();
});

test.skipIf(!chromium.runs)(chromium.title("a page that draws nothing is opened as it stands once it has had its time"), async () => {
    const { context, said, opened, load } = await windowOn(0);
    await load(origin);
    await opened;
    expect(said).toEqual(["opening", "opened"]);
    await context.close();
});

test.skipIf(!chromium.runs)(chromium.title("a page that can be neither watched nor loaded is opened all the same, and logged"), async () => {
    const { context, said, warned, opened, load } = await windowOn(0, (page) => page.close());
    await load(origin);
    await opened;
    expect(said).toEqual(["opening", "opened"]);
    expect(warned).toHaveLength(2);
    await context.close();
});
