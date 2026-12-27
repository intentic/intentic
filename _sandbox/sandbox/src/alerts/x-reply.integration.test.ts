import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { requires } from "@intentic/testing/requires";
import { createTurnMounts } from "../agent/tools/turn-mounts.js";
import { createBrowserRouter } from "../browser/tools/browser-router.js";
import { evaluated } from "../browser/tools/evaluate-answer.js";
import { createAlertStore } from "./alerts-store.js";
import { prepareXReply } from "./x-reply.js";

const playwright = await import("playwright").catch(() => undefined);
const chromium = requires(playwright !== undefined && existsSync(playwright.chromium.executablePath()), "Playwright's Chromium", {
    absentOnCi: "The daemon suites on CI run without the browser pack.",
});

// The browser is isolated and offline. Its only page is this fixture, including an old reply and an unrelated button.
const THREAD = `<!doctype html><meta charset="utf-8"><a aria-label="Profile" href="/me">Me</a>
<article><a href="/theo/status/1">Now</a><div lang="en">A post</div></article>
<article><a href="/me/status/2">Earlier</a><div lang="en">Old reply</div></article>
<section><textarea aria-label="Post your reply"></textarea><button id="submit">Reply</button></section>
<button onclick="document.title='wrong'">Reply</button>
<script>
document.querySelector('#submit').onclick = () => {
    document.title += 'sent';
    const article = document.createElement('article');
    article.innerHTML = '<a href="/me/status/3">Now</a><div style="white-space:pre-wrap" lang="en"></div>';
    article.querySelector('div').textContent = document.querySelector('textarea').value;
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

describe.skipIf(!chromium.runs)(chromium.title("a direct X reply through the real browser tool"), () => {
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
    const prepare = () =>
        prepareXReply(
            { turnMounts, capabilities: { get: async (account) => ({ id: account, kind: "browser", config: { platform: "x" } }) } },
            direct,
            "watch",
        );
    beforeAll(async () => {
        lease.open({ name: "browser", target: { kind: "browser", router } });
        expect(
            await run(`async page => {
            await page.context().setOffline(true);
            await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: ${JSON.stringify(THREAD)} }));
            return true;
        }`),
        ).toEqual({ value: true });
    }, 60_000);
    afterAll(() => lease.release());

    test("opens before the card, clicks once with the approved edit and returns its new permalink", async () => {
        const alerts = createAlertStore({ raised: nothing, nudged: nothing, ended: nothing, changed: nothing, wake: () => nothing });
        const { id } = alerts.raise(direct, "watch", await prepare());
        expect(await run("async page => page.title()")).toEqual({ value: "" });
        const text = 'literal "${value}" & `code`\nsecond line 🐨';
        alerts.answer(id, { kind: "send", text }, "me");
        const alert = await alerts.wait(id, 15_000, new AbortController().signal);
        expect(alert.outcome).toMatchObject({ ok: true, url: "https://x.com/me/status/3" });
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
});
