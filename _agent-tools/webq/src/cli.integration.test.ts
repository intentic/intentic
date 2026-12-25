/* The CLI end to end against a loopback fixture site: fetch, cache, query filtering, crawl with robots and caps, budget clipping. */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { captureCli, type CliOutcome } from "@intentic/agent-cli/testing";
import { requires } from "@intentic/testing/requires";
import { app } from "./app.js";
import { chromiumAvailable } from "./lib/browser.js";

const page = (title: string, body: string): string =>
    `<html><head><title>${title}</title></head><body>
    <nav><a href="/">Home</a><a href="/a">A</a></nav>
    <main><article>${body}</article></main>
    <footer><a href="/tos">Terms</a> Copyright</footer></body></html>`;

const paragraphs = (label: string): string =>
    Array.from(
        { length: 12 },
        (_, i) => `<p>${label} paragraph ${i} with plenty of dense readable words in a complete sentence about topics agents research.</p>`,
    ).join("");

let server: Server;
let base = "";
let home = "";

const routes = (): Record<string, { body: string; type?: string }> => ({
    "/": {
        body: page(
            "Home",
            `<h1>Docs home</h1>${paragraphs("home")}<p><a href="/a">Alpha guide</a> <a href="/sub/c">Webhooks retry reference</a> <a href="/blocked">Secret</a> <a href="https://offsite.example/x">Offsite</a> <a href="/gone">Gone</a></p>`,
        ),
    },
    "/a": { body: page("Alpha", `<h1>Alpha</h1>${paragraphs("alpha")}`) },
    "/sub/c": { body: page("Webhooks", `<h1>Webhook retries</h1><p>webhook retry policy with backoff.</p>${paragraphs("webhook retry")}`) },
    "/blocked": { body: page("Blocked", "<h1>Never fetched</h1>") },
    "/robots.txt": { body: "User-agent: *\nDisallow: /blocked\n", type: "text/plain" },
    "/plain.json": { body: JSON.stringify({ hello: "world" }), type: "application/json" },
});

beforeAll(async () => {
    server = createServer((req, res) => {
        // A connection cut before any answer: the one failure a crawl can only name, never count as a status.
        if (req.url === "/cut") {
            req.socket.destroy();
            return;
        }
        // Never answered.
        if (req.url === "/slow") {
            return;
        }
        if (req.url === "/huge") {
            res.writeHead(200, { "content-type": "text/plain" });
            res.end(Buffer.alloc(11 * 1024 * 1024, "word "));
            return;
        }
        // One paragraph on one long line: no line boundary falls inside a budget.
        if (req.url === "/wall") {
            res.writeHead(200, { "content-type": "text/html" });
            res.end(page("Wall", `<h1>Wall</h1><p>${"an unbroken paragraph of words that never once breaks its line ".repeat(200)}</p>`));
            return;
        }
        const route = routes()[(req.url ?? "/").split("?")[0] ?? "/"];
        if (route === undefined) {
            res.writeHead(404, { "content-type": "text/html" });
            res.end("<html><body>nope</body></html>");
            return;
        }
        res.writeHead(200, { "content-type": route.type ?? "text/html; charset=utf-8" });
        res.end(route.body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    home = mkdtempSync(join(tmpdir(), "webq-test-"));
    process.env["WEBQ_HOME"] = home;
});

afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    delete process.env["WEBQ_HOME"];
    rmSync(home, { recursive: true, force: true });
});

const webq = (...args: string[]): Promise<CliOutcome> => captureCli(app, args);

describe("webq fetch", () => {
    it("prints a capsule, clips to the budget, and saves the whole page", async () => {
        const { out, exitCode } = await webq("fetch", `${base}/a`, "--budget", "60");
        expect(exitCode).toBe(0);
        expect(out).toContain("webq: Alpha");
        expect(out).toContain("· network");
        const path = /saved: (\S+)/.exec(out)?.[1] ?? "";
        const file = readFileSync(path, "utf8");
        expect(file).toContain(`url: ${base}/a`);
        expect(file).toContain("alpha paragraph 11");
        // The cut names the saved file's line the rest starts on, counted past its front matter.
        const resume = Number(/ from line (\d+), or raise --budget\]\n$/.exec(out)?.[1]);
        expect(out).toContain(`continue with Read ${path} from line ${resume}, or raise --budget]`);
        const printed = out.slice(out.indexOf("\n---\n") + 5, out.indexOf("\n[cut ")).split("\n").slice(0, -1);
        const lines = file.split("\n");
        const firstLine = resume - printed.length;
        expect(lines[firstLine - 2]).toBe("---");
        expect(lines.slice(firstLine - 1, resume - 1)).toEqual(printed);
    });

    it("a page that is one long line is cut inside it, never printed empty", async () => {
        const { out } = await webq("fetch", `${base}/wall`, "--budget", "50");
        const path = /saved: (\S+)/.exec(out)?.[1] ?? "";
        const line = Number(/characters into line (\d+) of/.exec(out)?.[1]);
        const shown = out.slice(out.indexOf("\n---\n") + 5, out.indexOf("\n\n[cut ")).split("\n").at(-1) ?? "";
        expect(shown).toContain("an unbroken paragraph of words");
        // The line it names is the one the cut is in, as the saved file numbers it.
        expect(readFileSync(path, "utf8").split("\n")[line - 1]?.startsWith(shown)).toBe(true);
        expect(out).toContain(`continue with Read ${path} from line ${line}, or raise --budget]`);
    });

    it("serves the second fetch from cache, unless --fresh", async () => {
        expect((await webq("fetch", `${base}/a`, "--budget", "0")).out).toContain("· cache");
        expect((await webq("fetch", `${base}/a`, "--budget", "0", "--fresh")).out).toContain("· network");
    });

    // The static fetch stops at 10 MB: every reading of it says so, the cached one too.
    it("a page past the byte cap says it is cut short, from the cache as well", async () => {
        expect((await webq("fetch", `${base}/huge`, "--budget", "0")).out).toContain("this page is cut short");
        const cached = await webq("fetch", `${base}/huge`, "--budget", "0");
        expect(cached.out).toContain("· cache");
        expect(cached.out).toContain("this page is cut short");
    });

    it("keeps only query-relevant blocks and says what it kept", async () => {
        const { out } = await webq("fetch", `${base}/sub/c`, "--query", "topics agents research", "--budget", "200");
        expect(out).toContain("query kept 12/13 blocks");
        expect(out).not.toContain("policy with backoff");
        expect((await webq("fetch", `${base}/sub/c`, "--query", "backoff", "--budget", "200")).out).toContain("query matched too little (1/13 blocks): kept the whole page");
    });

    it("fences non-HTML text content instead of parsing it", async () => {
        const { out } = await webq("fetch", `${base}/plain.json`, "--budget", "100");
        expect(out).toContain("```json");
        expect(out).toContain('"hello"');
    });

    it("exits 1 on an HTTP error page, and says so first, with its code", async () => {
        const { out, exitCode } = await webq("fetch", `${base}/gone`, "--budget", "0");
        expect(exitCode).toBe(1);
        expect(out.startsWith(`webq: error: not_found: HTTP 404 from ${base}/gone\nwebq: next: check the URL; `)).toBe(true);
    });

    it("a host that refuses the connection is fetch_failed, exit 2, with no stack", async () => {
        const { out, exitCode } = await webq("fetch", "http://127.0.0.1:1/", "--fresh");
        expect(exitCode).toBe(2);
        expect(out).toBe("webq: error: fetch_failed: http://127.0.0.1:1/: ECONNREFUSED\nwebq: next: check the URL's host and port: nothing is listening there\n");
    });

    it("a page slower than --timeout is a timeout, with a longer one as the next step", async () => {
        const { out, exitCode } = await webq("fetch", `${base}/slow`, "--timeout", "1", "--fresh");
        expect(exitCode).toBe(2);
        expect(out).toBe(`webq: error: timeout: ${base}/slow did not answer within 1s\nwebq: next: webq fetch ${base}/slow --timeout 60\n`);
    });

    it("a mistyped flag is a usage error pointing at the verb's help", async () => {
        const { err, exitCode } = await webq("fetch", `${base}/a`, "--max-pages", "3");
        expect(exitCode).toBe(2);
        expect(err).toBe("webq: error: usage: No flag registered for --max-pages\nwebq: next: webq fetch --help\n");
    });
});

describe("webq crawl", () => {
    it("crawls the site under its caps, obeying robots and staying on-origin", async () => {
        const outDir = join(home, "crawl-basic");
        const { out, exitCode } = await webq("crawl", `${base}/`, "--max-pages", "10", "--out", outDir, "--fresh");
        expect(exitCode).toBe(0);
        expect(out).toContain("3 pages");
        expect(out).toContain("robots 1");
        expect(out).toContain("offsite 1");
        // Two links lied: /gone from the home page and /tos from every footer.
        expect(out).toContain("http-errors 2");
        const files = readdirSync(outDir);
        expect(files).toContain("index.md");
        expect(files).toContain("index.json");
        expect(files.join(" ")).not.toContain("blocked");
        expect(readFileSync(join(outDir, "index.md"), "utf8")).toContain("| Alpha |");
    });

    it("--include and --exclude take globs, matched anywhere in the URL", async () => {
        const { out } = await webq("crawl", `${base}/`, "--exclude", "*/sub/*", "--exclude", "*.pdf", "--out", join(home, "crawl-globs"));
        expect(out).toContain("2 pages");
        expect(out).toContain("filtered 1");
    });

    it("visits query-relevant links first under a tight cap", async () => {
        const outDir = join(home, "crawl-query");
        const { out } = await webq("crawl", `${base}/`, "--query", "webhook retries", "--max-pages", "2", "--out", outDir, "--fresh");
        expect(out).toContain("2 pages");
        expect(out).toContain("/sub/c");
        expect(out).not.toContain(`${base}/a →`);
        expect(out).toContain("beyond-cap");
    });

    it("exits 1 when nothing could be crawled, with the failure line first", async () => {
        const { out, exitCode } = await webq("crawl", `${base}/gone`, "--max-pages", "2", "--out", join(home, "crawl-empty"), "--fresh");
        expect(exitCode).toBe(1);
        expect(out.startsWith(`webq: error: fetch_failed: crawl of ${base}/gone saved no pages: the start page answered an HTTP error\nwebq: next: webq fetch ${base}/gone\n`)).toBe(true);
    });

    it("names each page that failed, and why, beside the count", async () => {
        const { out, exitCode } = await webq("crawl", `${base}/cut`, "--max-pages", "1", "--out", join(home, "crawl-cut"), "--fresh");
        expect(out).toContain("skipped: errors 1");
        expect(out).toMatch(new RegExp(`failed: ${base}/cut: \\S`));
        expect(out).toMatch(new RegExp(`^webq: error: fetch_failed: crawl of ${base}/cut saved no pages: \\S`));
        expect(exitCode).toBe(1);
    });
});

describe("webq cache", () => {
    it("reports entries and clears them", async () => {
        const stats = await webq("cache");
        expect(stats.out).toMatch(/cache: \d+ entries/);
        const cleared = await webq("cache", "--clear");
        expect(cleared.out).toContain("cache cleared");
        const after = await webq("cache");
        expect(after.out).toContain("cache: 0 entries");
    });
});

// CI's verify-machine job installs it (ci.yml); ci-base carries no browser, so a stray one cannot wake other suites.
const chromium = requires(await chromiumAvailable(), "Playwright's Chromium (playwright install chromium)", { lane: "machine" });

describe("browser fallback", () => {
    it.skipIf(!chromium.runs)(chromium.title("renders an app-shell page through Chromium"), async () => {
        const shellServer = createServer((_req, res) => {
            res.writeHead(200, { "content-type": "text/html" });
            res.end(
                `<html><head><title>Shell</title></head><body><div id="root"></div><script>document.getElementById("root").innerHTML = "<h1>Hydrated</h1><p>Content that only exists after JavaScript ran in a real browser engine, long enough to clear the app-shell text threshold when rendered, with plenty of words to be sure the heuristic sees a real page.</p>";</script></body></html>`,
            );
        });
        await new Promise<void>((resolve) => shellServer.listen(0, "127.0.0.1", resolve));
        const shellBase = `http://127.0.0.1:${(shellServer.address() as AddressInfo).port}`;
        try {
            const { out } = await webq("fetch", `${shellBase}/`, "--budget", "100", "--fresh");
            expect(out).toContain("# Hydrated");
            expect(out).toContain("· browser");
        } finally {
            await new Promise((resolve) => shellServer.close(resolve));
        }
    });
});
