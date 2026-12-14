import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { packageRoot } from "@intentic/constants/node";
import { requires } from "@intentic/testing/requires";
import { chromium } from "playwright";

const browser = requires(existsSync(chromium.executablePath()), "Playwright's Chromium", {
    absentOnCi: "the sandbox image carries Chromium, the editor's unit test job does not",
});

it.skipIf(!browser.runs)(browser.title("only the viewer's origin can hand the opaque frame a page"), async () => {
    const dist = await mkdtemp(join(tmpdir(), "share-frame-"));
    const instance = await chromium.launch({ executablePath: chromium.executablePath() });
    try {
        await promisify(execFile)("pnpm", ["exec", "vite", "build", "--config", "vite.frame.config.ts", "--outDir", dist], { cwd: packageRoot(import.meta.url) });
        const page = await instance.newPage();
        await page.route("https://share.test/**", async (route) => {
            const path = new URL(route.request().url()).pathname;
            if (path === "/") {
                await route.fulfill({ contentType: "text/html", body: '<iframe sandbox="allow-scripts" src="/frame.html"></iframe>' });
            } else {
                await route.fulfill({ path: join(dist, path) });
            }
        });
        await page.goto("https://share.test/");
        const frame = page.frames()[1];
        if (frame === undefined) {
            throw new Error("the viewer has no frame");
        }
        await frame.evaluate(() => {
            const bytes = new TextEncoder().encode("<p>Wrong sender</p>");
            const data = { entry: "index.html", files: [{ path: "index.html", type: "text/html", bytes }] };
            window.dispatchEvent(new MessageEvent("message", { data, source: window.parent, origin: "https://other.test" }));
            window.dispatchEvent(new MessageEvent("message", { data, source: window, origin: window.location.origin }));
        });
        await page.evaluate(() => {
            const bytes = new TextEncoder().encode("<p>From the viewer</p>");
            window.frames[0]?.postMessage({ entry: "index.html", files: [{ path: "index.html", type: "text/html", bytes }] }, "*");
        });
        await frame.getByText("From the viewer").waitFor();
        expect(await frame.evaluate(() => window.origin)).toBe("null");
    } finally {
        await instance.close();
        await rm(dist, { recursive: true, force: true });
    }
});
