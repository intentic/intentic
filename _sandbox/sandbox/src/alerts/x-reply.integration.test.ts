import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { requires } from "@intentic/testing/requires";
import { createTurnMounts, type InProcessServer } from "../agent/tools/turn-mounts.js";
import { createBrowserRouter } from "../browser/tools/browser-router.js";
import { evaluated } from "../browser/tools/evaluate-answer.js";
import { createAlertStore } from "./alerts-store.js";
import { prepareXReply, type ReplyDeps } from "./x-reply.js";

const playwright = await import("playwright").catch(() => undefined);
const chromium = requires(playwright !== undefined && existsSync(playwright.chromium.executablePath()), "Playwright's Chromium", {
    absentOnCi: "The daemon suites on CI run without the browser pack.",
});

// The browser is isolated and offline. Its only page is this fixture, including an old reply and an unrelated button. As X
// does, it cuts a posted link short, gives a post an id that carries its time, and is slow to take a key where a test asks.
const THREAD = `<!doctype html><meta charset="utf-8"><a aria-label="Profile" href="/me">Me</a>
<article><a href="/theo/status/1">Now</a><div lang="en">A post</div></article>
<article><a href="/me/status/2">Earlier</a><div lang="en">Old reply</div></article>
<section><textarea aria-label="Post your reply"></textarea><button id="submit">Reply</button></section>
<button onclick="document.title='wrong'">Reply</button>
<script>
document.querySelector('textarea').oninput = () => {
    const until = performance.now() + (window.keyCostMs ?? 0);
    while (performance.now() < until);
};
document.querySelector('#submit').onclick = () => {
    document.title += 'sent';
    const article = document.createElement('article');
    const id = BigInt(Date.now() - 1288834974657) << 22n;
    article.innerHTML = '<a href="/me/status/' + id + '">Now</a><div style="white-space:pre-wrap" lang="en"></div>';
    article.querySelector('div').textContent = document.querySelector('textarea').value.replace(/https:\\/\\/(\\S{12})\\S*/g, '$1…');
    document.body.append(article);
};
</script>`;

const nothing = (): void => undefined;
const direct = {
    title: "Theo posted",
    source: { logo: "x", url: "https://x.com/theo/status/1", author: { name: "Theo", handle: "@theo" } },
    action: "Reply",
    limit: 280,
    as: { name: "Me", handle: "@me" },
    minutes: 15,
    otherwise: "nothing happens",
    delivery: { kind: "x-reply" as const, account: "test-x" },
    choices: [{ id: "a", text: "draft" }],
};

const POSTED = /^https:\/\/x\.com\/me\/status\/\d{10,}$/u;

describe.skipIf(!chromium.runs)(chromium.title("a direct X reply through the real browser tool"), () => {
    let dir = "";
    const turnMounts = createTurnMounts({ baseUrl: () => "http://127.0.0.1:1/mcp" });
    const lease = turnMounts.lease("watch", { granted: ["test-x"] });
    const router = createBrowserRouter(
        { accounts: { "test-x": "fixture" }, owners: { fixture: { port: 0 } }, backendEnv: {} },
        {
            toolSchemas: async () => [],
            prepare: async () => {
                const cli = join(dirname(createRequire(import.meta.url).resolve("@playwright/mcp/package.json")), "cli.js");
                return {
                    command: process.execPath,
                    args: [
                        cli,
                        "--isolated",
                        "--headless",
                        "--no-sandbox",
                        "--browser",
                        "chromium",
                        "--executable-path",
                        playwright!.chromium.executablePath(),
                        // Every browser this server opens, a reopened one too, has only the fixture to load.
                        "--init-page",
                        join(dir, "only-the-fixture.cjs"),
                    ],
                    env: {},
                };
            },
        },
    );
    let callId = 0;
    const run = async (code: string) =>
        evaluated(
            (await router.handle({
                jsonrpc: "2.0",
                id: ++callId,
                method: "tools/call",
                params: { name: "browser_run_code_unsafe", arguments: { account: "test-x", code } },
            })) ?? {},
        );
    const capabilities: ReplyDeps["capabilities"] = { get: async (account) => ({ id: account, kind: "browser", config: { platform: "x" } }) };
    const prepare = () => prepareXReply({ turnMounts, capabilities }, direct, "watch");
    const onPage = (expression: string) => run(`async page => page.evaluate(() => ${expression})`);
    const sentAndTyped = () => run("async page => [await page.title(), await page.locator('textarea').inputValue()]");
    beforeAll(async () => {
        dir = await mkdtemp(join(tmpdir(), "x-reply-"));
        await writeFile(
            join(dir, "only-the-fixture.cjs"),
            `exports.default = async ({ page }) => {
                await page.context().setOffline(true);
                await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: ${JSON.stringify(THREAD)} }));
            };`,
        );
        lease.open({ name: "browser", target: { kind: "browser", router } });
        expect(await run("async page => page.url()")).toEqual({ value: "about:blank" });
    }, 60_000);
    afterAll(async () => {
        lease.release();
        await rm(dir, { recursive: true, force: true });
    });

    test("opens before the card, clicks once with the approved edit and returns its new permalink", async () => {
        const alerts = createAlertStore({ raised: nothing, nudged: nothing, ended: nothing, changed: nothing, wake: () => nothing });
        const { id } = alerts.raise(direct, "watch", await prepare());
        expect(await run("async page => page.title()")).toEqual({ value: "" });
        const text = 'literal "${value}" & `code`\nsecond line 🐨';
        alerts.answer(id, { kind: "send", text }, "me");
        const alert = await alerts.wait(id, 15_000, new AbortController().signal);
        expect(alert.outcome).toMatchObject({ ok: true, url: expect.stringMatching(POSTED) });
        expect(await run("async page => [await page.title(), await page.locator('textarea').inputValue()]")).toEqual({ value: ["sent", text] });
    }, 30_000); // The 15-second receipt wait sits between loading the thread in Chromium and reading back the posted text.

    test("an account switch or an existing draft stops the send before typing", async () => {
        const deliver = await prepare();
        await run(`async page => page.evaluate(() => document.querySelector('a').href='/other')`);
        expect(await deliver?.("stop")).toMatchObject({ ok: false });
        expect(await run("async page => page.locator('textarea').inputValue()")).toEqual({ value: "" });
        await run(
            `async page => { await page.evaluate(() => document.querySelector('a').href='/me'); await page.locator('textarea').fill("my draft"); }`,
        );
        expect(await deliver?.("stop")).toMatchObject({ ok: false });
        expect(await run("async page => [await page.title(), await page.locator('textarea').inputValue()]")).toEqual({ value: ["", "my draft"] });
    }, 30_000); // Seven sequential Playwright calls each wait for Chromium to settle, which can exceed the default on a busy runner.

    test("a full-length reply goes out on a page that is slow to take each key", async () => {
        const deliver = await prepare();
        await onPage("window.keyCostMs = 16");
        const text = "a word of it, ".repeat(20).trim().padEnd(280, ".");
        expect(await deliver?.(text)).toMatchObject({ ok: true, url: expect.stringMatching(POSTED) });
        expect(await sentAndTyped()).toEqual({ value: ["sent", text] });
    }, 60_000); // 280 keys at 16 ms each, between the loads and reads the other tests do.

    test("a reply whose link X cuts short is still found on the thread", async () => {
        const deliver = await prepare();
        expect(await deliver?.("it is in https://example.com/docs/getting-started/first-run")).toMatchObject({
            ok: true,
            url: expect.stringMatching(POSTED),
        });
        expect(await onPage("[...document.querySelectorAll('div[lang]')].at(-1).innerText")).toEqual({ value: "it is in example.com/…" });
    }, 30_000); // As above: several calls, each waiting for Chromium to settle.

    test("a browser closed while the card stood is opened on the thread again", async () => {
        const deliver = await prepare();
        await router.handle({
            jsonrpc: "2.0",
            id: ++callId,
            method: "tools/call",
            params: { name: "browser_close", arguments: { account: "test-x" } },
        });
        expect(await deliver?.("still here")).toMatchObject({ ok: true, url: expect.stringMatching(POSTED) });
        expect(await sentAndTyped()).toEqual({ value: ["sent", "still here"] });
    }, 60_000); // A second Chromium starts in the middle.

    test("what stops short of the press is said as not sent, so the person need not look for it", async () => {
        const deliver = await prepare();
        await onPage("document.querySelector('#submit').disabled = true");
        expect(await deliver?.("refused")).toMatchObject({ ok: false, words: expect.stringMatching(/^Reply not sent/u) });
        const again = await prepare();
        await run(`async page => { await page.goto("about:blank"); await page.route("https://x.com/**", route => route.abort()); }`);
        expect(await again?.("no thread")).toMatchObject({ ok: false, words: expect.stringMatching(/^Reply not sent/u) });
        await run(`async page => page.unroute("https://x.com/**")`);
    }, 60_000); // Two sends, one of which waits for a button that never comes alive.

    test("a call that reaches the page late never presses, since the card has already given up on it", async () => {
        const slow: InProcessServer = {
            close: nothing,
            handle: async (message, signal) => {
                await new Promise((resolve) => setTimeout(resolve, 400));
                return router.handle(message, signal);
            },
        };
        const late = turnMounts.lease("late", { granted: ["test-x"] });
        late.open({ name: "browser", target: { kind: "browser", router: slow } });
        const deliver = await prepareXReply({ turnMounts, capabilities, pressWithinMs: 200 }, direct, "late");
        expect(await deliver?.("too late")).toMatchObject({ ok: false, words: expect.stringMatching(/^Reply not sent/u) });
        expect(await sentAndTyped()).toEqual({ value: ["", ""] });
    }, 30_000); // As above: several calls, each waiting for Chromium to settle.
});
