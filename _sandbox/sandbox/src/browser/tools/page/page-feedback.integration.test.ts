import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { RpcMessage } from "../../../agent/tools/turn-mounts.js";
import type { Prepared } from "../backend/browser-backend.js";
import { type BrowserRouter, createBrowserRouter, createSchemaCache } from "../browser-router.js";
import { launchedBrowserSpec, writeBrowserConfig } from "../browser-tools.js";
import { FULL_BUDGET } from "./snapshot-views.js";

// The router in front of a real @playwright/mcp backend and a real headless Chromium, with the config every agent browser
// gets (writeBrowserConfig: 350 ms settle, 30 s action timeout), on pages served over http from this process: a
// snapshot cut as asked, an action answered with what it changed, a covered element refused within seconds, and a request
// list that stays bounded while a page reloads itself.

const ACTIONS = `<!doctype html><title>Actions</title>
<h1>Shop</h1>
<form aria-label="Order">
  <label>Name <input id="name"></label>
  <button type="button" onclick="document.getElementById('confirm').showModal()">Open dialog</button>
  <button type="button">Nothing</button>
  <button type="button" onclick="this.textContent = 'Clicked ' + (window.clicks = (window.clicks || 0) + 1)">Count</button>
</form>
<p>Delivery takes two days.</p>
<dialog id="confirm" aria-label="Confirm order"><p>Place the order?</p><button onclick="this.closest('dialog').close()">Cancel</button><button>Place order</button></dialog>
<a href="/covered">Next page</a>`;

const COVERED = `<!doctype html><title>Covered</title>
<button onclick="document.title = 'clicked'">Buy</button>
<div id="ov" class="backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,.4)"></div>`;

// A loading screen with a spinner, gone after 1.5 s: the click must wait for it, not be refused.
const LOADING = `<!doctype html><title>Loading</title>
<style>@keyframes spin { to { transform: rotate(360deg) } } .spinner { width: 20px; height: 20px; border: 3px solid #000; border-top-color: transparent; border-radius: 50%; animation: spin 1s linear infinite }</style>
<button onclick="document.title = 'clicked'">Buy</button>
<div id="wait" style="position:fixed;inset:0;background:rgba(255,255,255,.8)"><div class="spinner"></div></div>
<script>setTimeout(() => document.getElementById("wait").remove(), 1500)</script>`;

// A button visible but under a fixed banner where the page opens, clear once scrolled to the middle: the click must find
// its way, as Playwright's own retries do, not be refused.
const STICKY = `<!doctype html><title>Sticky</title>
<div style="height: 300vh"></div>
<button style="position: absolute; top: calc(100vh - 60px); left: 20px" onclick="document.title = 'clicked'">Buy</button>
<div id="banner" style="position: fixed; left: 0; right: 0; bottom: 0; height: 150px; background: #eee">We use cookies</div>`;

// Long enough that a plain snapshot passes FULL_BUDGET.
const LONG = `<!doctype html><title>Long</title><form role="search"><input aria-label="Search the site"><button>Search</button></form>
${Array.from(
    { length: 80 },
    (_section, section) =>
        `<h2>Section ${section}</h2><p>${Array.from({ length: 12 }, (_line, line) => `Plain sentence ${line} of section ${section}, with <a href="/s${section}/${line}">link ${section}.${line}</a> inside it.`).join(" ")}</p>`,
).join("\n")}`;

// 1,300 pictures between two API calls, then one reload of its own: past the 2,000 requests a tab keeps, with no
// navigation by the agent, which is all that clears the list upstream.
const RELOADS = `<!doctype html><title>Loading</title><script>
const picture = (n) => new Promise((done) => { const image = new Image(); image.onload = image.onerror = done; image.src = "/picture/" + n; });
addEventListener("load", async () => {
    const load = Number(sessionStorage.load ?? 0) + 1;
    sessionStorage.load = load;
    await fetch("/api/first?load=" + load);
    for (let n = 0; n < 1300; n += 50) await Promise.all(Array.from({ length: 50 }, (_picture, at) => picture(n + at)));
    await (await fetch("/api/last?load=" + load)).text();
    if (load === 1) location.reload(); else document.body.append("Settled");
});
</script><body></body>`;

const PAGES = new Map([
    ["/actions", ACTIONS],
    ["/covered", COVERED],
    ["/loading", LOADING],
    ["/sticky", STICKY],
    ["/long", LONG],
    ["/reloads", RELOADS],
]);

const chromiumPath = async (): Promise<string | undefined> => {
    try {
        const { chromium } = await import("playwright");
        return existsSync(chromium.executablePath()) ? chromium.executablePath() : undefined;
    } catch {
        // no playwright, no Chromium: the tests below have nothing to drive and skip.
        return undefined;
    }
};

const McpPackageSchema = z.object({ bin: z.union([z.string().transform((bin) => [bin]), z.record(z.string(), z.string()).transform((bins) => Object.values(bins))]) });

const mcpCli = (): string => {
    const require = createRequire(import.meta.url);
    const pkg = McpPackageSchema.parse(require("@playwright/mcp/package.json"));
    return join(dirname(require.resolve("@playwright/mcp/package.json")), pkg.bin[0] ?? "cli.js");
};

interface Harness {
    readonly base: string;
    readonly outputDir: string;
    readonly call: (name: string, args?: Record<string, unknown>) => Promise<ToolResult>;
}

const ToolResultSchema = z.object({ content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })), isError: z.boolean().optional() });
type ToolResult = z.infer<typeof ToolResultSchema> & { readonly text: string };

let harness: Harness | undefined;
let router: BrowserRouter | undefined;
let server: Server | undefined;
let root: string | undefined;

beforeAll(async () => {
    const executablePath = await chromiumPath();
    if (executablePath === undefined) {
        return;
    }
    server = createServer((request, response) => {
        response.setHeader("content-type", "text/html");
        response.end(PAGES.get(request.url ?? "") ?? (request.url?.startsWith("/api/") ? `answer to ${request.url}` : "<title>Missing</title>"));
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const port = z.object({ port: z.number() }).parse(server.address()).port;
    root = mkdtempSync(join(tmpdir(), "page-feedback-"));
    const outputDir = join(root, "artifacts");
    const cli = mcpCli();
    const schemas = createSchemaCache();
    const probe = { command: process.execPath, args: [cli, "--browser", "chromium", "--executable-path", executablePath, "--no-sandbox", "--isolated", "--headless"] };
    const opened = createBrowserRouter(
        { accounts: {}, owners: { web: { port: 0 } }, soleOwner: "web", backendEnv: {} },
        {
            toolSchemas: () => schemas(join(root ?? tmpdir(), "tools.json"), probe),
            prepare: async (): Promise<Prepared> =>
                launchedBrowserSpec(
                    { cli, executablePath },
                    { configPath: await writeBrowserConfig(`page-feedback-${process.pid}`, 0, undefined), outputDir, display: undefined },
                    ["--isolated"],
                ),
            outputDir,
        },
    );
    router = opened;
    let id = 0;
    const rpc = async (method: string, params: Record<string, unknown>): Promise<RpcMessage | undefined> => opened.handle({ jsonrpc: "2.0", id: ++id, method, params });
    await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
    harness = {
        base: `http://127.0.0.1:${port}`,
        outputDir,
        call: async (name, args = {}) => {
            const result = ToolResultSchema.parse((await rpc("tools/call", { name, arguments: args }))?.result);
            return { ...result, text: result.content.map((block) => block.text ?? "").join("\n") };
        },
    };
    // A cold @playwright/mcp and Chromium take seconds to start on a loaded machine, far past the default.
}, 60_000);

afterAll(async () => {
    router?.close();
    server?.close();
    if (root !== undefined) {
        await rm(root, { recursive: true, force: true });
    }
});

// The ref a snapshot or summary prints for the first line matching `pattern`.
const refOf = (text: string, pattern: RegExp): string => {
    const line = text.split("\n").find((each) => pattern.test(each)) ?? "";
    const ref = /\[ref=([^\]]+)\]/u.exec(line)?.[1];
    if (ref === undefined) {
        throw new Error(`no ref on a line matching ${String(pattern)} in:\n${text}`);
    }
    return ref;
};

const changesOf = (result: ToolResult): string => result.text.slice(result.text.indexOf("### Changes"));

test("interactive, query and maxChars each cut the snapshot as asked", async () => {
    if (harness === undefined) {
        return;
    }
    await harness.call("browser_navigate", { url: `${harness.base}/actions` });
    const interactive = await harness.call("browser_snapshot", { mode: "interactive" });
    expect(interactive.text).toMatch(/- form "Order" \[ref=[^\]]+\]\n {2}- textbox "Name" \[ref=/u);
    expect(interactive.text).toContain('button "Open dialog" [ref=');
    expect(interactive.text).toContain('link "Next page" [ref=');
    expect(interactive.text).not.toContain("Delivery takes two days.");

    const query = await harness.call("browser_snapshot", { query: "delivery|next" });
    expect(query.text).toContain("Delivery takes two days.");
    expect(query.text).toContain('link "Next page"');
    expect(query.text).not.toContain('button "Open dialog"');

    const none = await harness.call("browser_snapshot", { query: "no such words" });
    expect(none.text).toContain('Nothing in the snapshot matches "no such words"');

    const capped = await harness.call("browser_snapshot", { maxChars: 120 });
    expect(capped.text).toMatch(/Cut at \d+ of \d+ characters/u);
    expect(capped.text).toContain("Narrow it with `query`");
    // Drives a real Chromium through several calls (navigation, snapshots, clicks with the 350 ms settle each).
}, 60_000);

test("a plain snapshot past the budget answers with the interactive form and where the whole one is", async () => {
    if (harness === undefined) {
        return;
    }
    await harness.call("browser_navigate", { url: `${harness.base}/long` });
    const full = await harness.call("browser_snapshot", { mode: "full" });
    expect(full.text.length).toBeGreaterThan(FULL_BUDGET);
    const plain = await harness.call("browser_snapshot");
    expect(plain.text).toContain("so this is its interactive form");
    expect(plain.text).toContain('textbox "Search the site" [ref=');
    expect(plain.text).not.toContain("Plain sentence");
    expect(plain.text.length).toBeLessThan(FULL_BUDGET + 2_000);
    const saved = /The whole snapshot is in (\S+\.yml)\./u.exec(plain.text)?.[1] ?? "";
    expect(saved.startsWith(harness.outputDir)).toBe(true);
    expect(readFileSync(saved, "utf8")).toContain("Plain sentence 11 of section 79");
    // Drives a real Chromium through several calls (navigation, snapshots, clicks with the 350 ms settle each).
}, 60_000);

test("a click that opens a dialog says what appeared; one that does nothing says so", async () => {
    if (harness === undefined) {
        return;
    }
    const opened = await harness.call("browser_navigate", { url: `${harness.base}/actions` });
    expect(changesOf(opened)).toContain('- New page: "Actions"');
    const snapshot = await harness.call("browser_snapshot");

    const nothing = await harness.call("browser_click", { target: refOf(snapshot.text, /button "Nothing"/u) });
    expect(changesOf(nothing)).toContain("- Focus: button \"Nothing\"");
    const again = await harness.call("browser_click", { target: refOf(snapshot.text, /button "Nothing"/u) });
    expect(changesOf(again)).toContain("Nothing on the page changed");

    const dialog = await harness.call("browser_click", { target: refOf(snapshot.text, /button "Open dialog"/u) });
    const changes = changesOf(dialog);
    expect(changes).toContain("- Appeared:");
    expect(changes).toMatch(/dialog "Confirm order" \[ref=/u);
    expect(changes).toContain("Place the order?");
    expect(changes).toMatch(/button "Place order" \[ref=/u);
    // The backend's own link to the whole snapshot stays.
    expect(dialog.text).toMatch(/- \[Snapshot\]\([^)]+\.yml\)/u);

    const cancel = await harness.call("browser_click", { target: refOf(changes, /button "Cancel"/u) });
    expect(changesOf(cancel)).toContain("- Gone:");
    expect(changesOf(cancel)).toMatch(/dialog "Confirm order" \[ref=/u);
    // Drives a real Chromium through several calls (navigation, snapshots, clicks with the 350 ms settle each).
}, 60_000);

test("typing and a counter's new text come back as changes to the element, by ref", async () => {
    if (harness === undefined) {
        return;
    }
    await harness.call("browser_navigate", { url: `${harness.base}/actions` });
    const snapshot = await harness.call("browser_snapshot");
    const typed = await harness.call("browser_type", { target: refOf(snapshot.text, /textbox "Name"/u), text: "Ada" });
    expect(typed.text).not.toContain("### Snapshot changes since");
    expect(changesOf(typed)).toMatch(/- Changed:\n {2}- textbox "Name" \[ref=[^\]]+\]: "" → "Ada"/u);
    const counted = await harness.call("browser_click", { target: refOf(snapshot.text, /button "Count"/u) });
    expect(changesOf(counted)).toContain("Clicked 1");
    // Drives a real Chromium through several calls (navigation, snapshots, clicks with the 350 ms settle each).
}, 60_000);

test("a click on a covered element is refused naming the cover, not left to time out; one under a loading screen waits and lands", async () => {
    if (harness === undefined) {
        return;
    }
    await harness.call("browser_navigate", { url: `${harness.base}/covered` });
    const snapshot = await harness.call("browser_snapshot");
    const covered = await harness.call("browser_click", { target: refOf(snapshot.text, /button "Buy"/u) });
    expect(covered.isError).toBe(true);
    expect(covered.text).toContain('is covered. At its centre');
    expect(covered.text).toContain('<div id="ov" class="backdrop">');
    expect(covered.text).toContain("browser_press_key Escape");

    await harness.call("browser_navigate", { url: `${harness.base}/loading` });
    const loading = await harness.call("browser_snapshot");
    const waited = await harness.call("browser_click", { target: refOf(loading.text, /button "Buy"/u) });
    expect(waited.isError).toBeUndefined();
    expect(changesOf(waited)).toContain('- Title: "Loading" → "clicked"');

    await harness.call("browser_navigate", { url: `${harness.base}/sticky` });
    const sticky = await harness.call("browser_snapshot");
    const scrolled = await harness.call("browser_click", { target: refOf(sticky.text, /button "Buy"/u) });
    expect(scrolled.isError).toBeUndefined();
    expect(changesOf(scrolled)).toContain('- Title: "Sticky" → "clicked"');
    // Drives a real Chromium through several calls (navigation, snapshots, clicks with the 350 ms settle each).
}, 60_000);

// A dev server's page reloads itself after each edit, and a tab that kept every request until the agent navigated grew
// without end (2026-12-26). @playwright/mcp bounds the list since 1.67; this is what tells of a version that stops.
test("a page that reloads itself keeps its latest requests alone, each under the number it had", async () => {
    if (harness === undefined) {
        return;
    }
    await harness.call("browser_navigate", { url: `${harness.base}/reloads` });
    await harness.call("browser_wait_for", { text: "Settled", time: 60 });
    // The document, the first call, its pictures and the last call, twice over: 2,606 requests, of which the last 1,000
    // stay, numbered on from what this browser asked for before.
    const list = await harness.call("browser_network_requests", { all: true, filter: "/api/" });
    const listed = [...list.text.matchAll(/^(\d+)\. \[GET\] \S+\/api\/(first|last)/gmu)].map(([, number, name]) => ({ name, number: Number(number) }));
    expect(listed.map(({ name }) => name)).toEqual(["last"]);
    const newest = listed[0]?.number ?? 0;
    expect(newest).toBeGreaterThanOrEqual(2_606);

    const last = await harness.call("browser_network_request", { index: newest, part: "response-body" });
    expect(last.text).toContain("answer to /api/last");
    const gone = await harness.call("browser_network_request", { index: newest - 1_000 });
    expect(gone.isError).toBe(true);
    expect(gone.text).toContain(`Request #${newest - 1_000} not found`);
    // 2,600 pictures through a real Chromium, on a machine that may be busy.
}, 120_000);
