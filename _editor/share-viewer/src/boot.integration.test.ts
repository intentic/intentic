import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { requires } from "@intentic/testing/requires";
import { type Browser, chromium, type Page } from "playwright";

// Only the production chunks reproduce the order in which the viewer's schemas first run. A caught Function() probe
// still fires securitypolicyviolation, and a missing tab icon makes Chromium ask the share host for /favicon.ico.
const browser = requires(existsSync(chromium.executablePath()), "Playwright's Chromium", {
    absentOnCi: "the sandbox image carries Chromium, the editor's unit test job does not",
});

describe.skipIf(!browser.runs)(browser.title("the built viewer on a share host"), () => {
    let dist: string;
    let server: Bun.Server<unknown>;
    let instance: Browser;
    let page: Page;

    beforeAll(async () => {
        dist = await mkdtemp(join(tmpdir(), "share-viewer-"));
        await promisify(execFile)("pnpm", ["exec", "vite", "build", "--outDir", dist], { cwd: join(import.meta.dirname, "..") });
        server = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch(request) {
                const { pathname } = new URL(request.url);
                if (pathname.startsWith("/s/")) {
                    return new Response(Bun.file(join(dist, "index.html")), { headers: { "content-security-policy": "script-src 'self'" } });
                }
                return pathname.startsWith("/assets/") ? new Response(Bun.file(join(dist, pathname))) : new Response(null, { status: 404 });
            },
        });
        instance = await chromium.launch({ executablePath: chromium.executablePath() });
        page = await instance.newPage({ locale: "en-US" });
        await page.addInitScript(() => {
            document.addEventListener("securitypolicyviolation", (event) => {
                document.documentElement.dataset["cspViolation"] = event.effectiveDirective;
            });
        });
        // A missing key boots the whole app without needing an API or a database.
        await page.goto(new URL("/s/AbCdEfGhIjKlMnOpQrStUv", server.url).href);
        await page.getByText("This link is incomplete").waitFor();
    });

    afterAll(async () => {
        await instance?.close();
        await server?.stop(true);
        if (dist !== undefined) {
            await rm(dist, { recursive: true, force: true });
        }
    });

    it("constructs the viewer schemas without probing eval", async () => {
        expect(await page.locator("html").getAttribute("data-csp-violation")).toBeNull();
    });

    it("loads the tab icon from the assets the host serves", async () => {
        const icon = await page.locator('link[rel="icon"]').evaluate((link: HTMLLinkElement) => link.href);
        expect(icon.startsWith(new URL("/assets/", server.url).href)).toBe(true);
        expect((await page.request.get(icon)).ok()).toBe(true);
    });
});
