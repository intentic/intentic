import { randomUUID } from "node:crypto";
import type { AlertRaise } from "@intentic/sandbox-contract/schemas/alerts";
import { ORPCError } from "@orpc/server";
import type { Page } from "playwright";
import { z } from "zod";
import type { InProcessServer, RpcMessage, TurnMounts } from "../agent/tools/turn-mounts.js";
import { ROUTED_BROWSER_SERVER } from "../browser/tools/browser-servers.js";
import { evaluated, ToolAnswerSchema } from "../browser/tools/evaluate-answer.js";
import type { Services } from "../composition.js";
import type { DeliverAnswer } from "./alerts-store.js";

export interface ReplyDeps {
    readonly turnMounts: Pick<TurnMounts, "holdingIn">;
    readonly capabilities: Pick<Services["capabilities"], "get">;
    /** How long after an answer its reply may still be pressed; absent is PRESS_WITHIN_MS, tests shorten it. */
    readonly pressWithinMs?: number;
}

// An answer may first have to get the browser back from another conversation, which can take 40 s (agent-browsers.ts), then
// load the thread and type. A call already handed to the browser runs on after its caller hung up, so the page keeps this
// limit itself: past it nothing is pressed, and a card that said "not confirmed" is never followed by the reply.
const PRESS_WITHIN_MS = 60_000;
// What follows the press: the click, the wait for the reply on the thread, and the browser tool letting the page settle.
const AFTER_PRESS_MS = 20_000;

const Result = z.object({
    state: z.enum(["ready", "unavailable", "blocked", "unconfirmed", "posted"]),
    path: z.string().optional(),
});
type ReplyResult = z.infer<typeof Result>;
interface Reply {
    readonly target: string;
    readonly me: string;
    readonly text?: string;
}

// Serialized into the turn's Playwright tool. The first call opens the thread while raising the card.
// Only the second call, after a person's answer, has text. Nothing from the card is executable code.
const replyOnPage = async (page: Page, { target, me, text, pressBy }: Reply & { readonly pressBy: number }): Promise<ReplyResult> => {
    const path = target.slice("https://x.com".length);
    const box = page.locator('textarea[aria-label="Post your reply"]');
    const button = box.locator("xpath=ancestor::*[.//button[normalize-space(.)='Reply']][1]").getByRole("button", { name: "Reply", exact: true });
    const blocked = async (): Promise<boolean> =>
        page
            .locator('[role="alert"], [role="dialog"], main:not(:has(article))')
            .filter({ hasText: /rate limit|unusual activity|automated|suspended|locked|try again later|sign in to|log in to|captcha/iu })
            .count()
            .then((n) => n > 0);
    const matches = async (value: string): Promise<boolean> =>
        page.evaluate(
            (expected) => {
                const boxes = document.querySelectorAll<HTMLTextAreaElement>('textarea[aria-label="Post your reply"]');
                return (
                    location.origin === "https://x.com" &&
                    location.pathname.toLowerCase() === expected.path.toLowerCase() &&
                    document.querySelector('a[aria-label="Profile"]')?.getAttribute("href")?.toLowerCase() === `/${expected.me}` &&
                    document.querySelector(`article a[href="${expected.path}" i]`) !== null &&
                    boxes.length === 1 &&
                    boxes[0]?.value === expected.value &&
                    !boxes[0].disabled
                );
            },
            { path, me, value },
        );

    let before: readonly (string | null)[] = [];
    // Everything short of the press. A step Playwright gives up on here has sent nothing.
    const prepared = async (): Promise<ReplyResult["state"]> => {
        // A long wait may have idled out the browser. Reopen only on a fresh page. Never type on a redirected one.
        if (text === undefined || page.url() === "about:blank") {
            await page.goto(target, { waitUntil: "domcontentloaded", timeout: 12_000 });
            await box.waitFor({ timeout: 12_000 }).catch(() => undefined);
        }
        if (await blocked()) {
            return "blocked";
        }
        if (!(await matches("")) || (await button.count()) !== 1) {
            return "unavailable";
        }
        if (text === undefined) {
            return "ready";
        }
        if (Date.now() > pressBy) {
            return "unavailable";
        }
        before = await page.locator(`article a[href^="/${me}/status/" i]`).evaluateAll((anchors) => anchors.map((a) => a.getAttribute("href")));
        // Key by key: X's grader is told of a pasted reply. A busy page may take tens of milliseconds for each of up to 280.
        await box.pressSequentially(text, { timeout: 20_000 });
        if (!(await matches(text))) {
            return "unavailable";
        }
        await button.click({ trial: true, timeout: 3_000 });
        return Date.now() > pressBy ? "unavailable" : "ready";
    };
    const state = await prepared().catch(() => "unavailable" as const);
    if (state !== "ready" || text === undefined) {
        return { state };
    }

    // Pressed once. A click that failed may have landed all the same, so only the thread says what came of it.
    const since = Date.now() - 60_000;
    await button.click({ timeout: 2_000 }).catch(() => undefined);
    // The receipt is a post by this account that was not there before: one made just now, by the time its id carries, or one
    // with these very words. Words alone would miss a reply whose link X cuts short.
    const permalink = await page
        .waitForFunction(
            (expected) => {
                if (location.origin !== "https://x.com" || location.pathname.toLowerCase() !== expected.path.toLowerCase()) {
                    return false;
                }
                for (const article of document.querySelectorAll("article")) {
                    const href = article.querySelector(`a[href^="/${expected.me}/status/" i]`)?.getAttribute("href") ?? "";
                    const id = /^\/\w+\/status\/(\d+)$/u.exec(href)?.[1];
                    if (id === undefined || expected.before.includes(href)) {
                        continue;
                    }
                    const madeAt = Number(BigInt(id) >> 22n) + 1_288_834_974_657;
                    if (madeAt >= expected.since || article.querySelector<HTMLElement>("div[lang]")?.innerText === expected.text) {
                        return href;
                    }
                }
                return false;
            },
            { before, me, path, text, since },
            { timeout: 7_000 },
        )
        .then(async (found) => found.jsonValue())
        .catch(() => undefined);
    if (!permalink) {
        return { state: (await blocked().catch(() => false)) ? "blocked" : "unconfirmed" };
    }
    return { state: "posted", path: permalink };
};

// Why the router turned a call away before any page heard of it (another conversation has the account, the browser did not
// start): a bare sentence, where everything the browser tool answers comes in `### ` sections.
const turnedAway = (answer: RpcMessage | undefined): string | undefined => {
    const read = ToolAnswerSchema.safeParse(answer?.result);
    const said = read.success && read.data.isError === true ? read.data.content.map(({ text }) => text ?? "").join("\n") : "";
    return said === "" || said.startsWith("### ") ? undefined : said;
};

const run = async (
    router: InProcessServer,
    account: string,
    reply: Reply,
    pressWithinMs: number,
): Promise<ReplyResult | { readonly state: "refused"; readonly why: string }> => {
    const code = `async (page) => (${replyOnPage.toString()})(page, ${JSON.stringify({ ...reply, pressBy: Date.now() + pressWithinMs })})`;
    const answer = await router.handle(
        {
            jsonrpc: "2.0",
            id: randomUUID(),
            method: "tools/call",
            params: { name: "browser_run_code_unsafe", arguments: { account, code } },
        },
        AbortSignal.timeout(pressWithinMs + AFTER_PRESS_MS),
    );
    const why = turnedAway(answer);
    if (why !== undefined) {
        return { state: "refused", why };
    }
    const result = evaluated(answer ?? {});
    return Result.parse("value" in result ? result.value : undefined);
};

export const prepareXReply = async (
    { turnMounts, capabilities, pressWithinMs = PRESS_WITHIN_MS }: ReplyDeps,
    input: AlertRaise,
    conversation: string | undefined,
): Promise<DeliverAnswer | undefined> => {
    if (input.delivery === undefined) {
        return undefined;
    }
    const { account } = input.delivery;
    const target = input.source?.url;
    const author = /^https:\/\/x\.com\/(\w{1,15})\/status\/\d+$/u.exec(target ?? "")?.[1];
    const me = /^@(\w{1,15})$/u.exec(input.as?.handle ?? "")?.[1]?.toLowerCase();
    if (
        target === undefined ||
        author === undefined ||
        me === undefined ||
        input.source?.logo !== "x" ||
        input.action !== "Reply" ||
        input.source.author?.handle?.toLowerCase() !== `@${author.toLowerCase()}` ||
        (input.limit ?? Infinity) > 280
    ) {
        throw new ORPCError("BAD_REQUEST", {
            message: "An X reply needs the post URL, matching author, sending handle and a limit of at most 280 characters.",
        });
    }
    const turn = conversation === undefined ? undefined : turnMounts.holdingIn(conversation);
    const browser = turn?.mounted().get(ROUTED_BROWSER_SERVER);
    const card = turn?.granted.includes(account) === true ? await capabilities.get(account) : undefined;
    if (turn === undefined || browser?.kind !== "browser" || card?.kind !== "browser" || card.config.platform !== "x") {
        throw new ORPCError("FORBIDDEN", { message: "This turn does not hold that X account." });
    }
    const ready = await run(browser.router, account, { target, me }, pressWithinMs).catch(() => undefined);
    if (ready?.state !== "ready") {
        const why = ready?.state === "refused" ? ready.why : "Could not verify the X account, post and empty reply box.";
        throw new ORPCError("CONFLICT", { message: ready?.state === "blocked" ? "X blocked the reply." : why });
    }
    return async (text) => {
        if (turn.mounted().get(ROUTED_BROWSER_SERVER) !== browser) {
            return { ok: false, words: "The X session ended before the reply could be sent." };
        }
        const result = await run(browser.router, account, { target, me, text }, pressWithinMs);
        if (result.state === "posted" && result.path?.toLowerCase().startsWith(`/${me}/status/`) && /^\/\w+\/status\/\d+$/u.test(result.path)) {
            return { ok: true, words: "Reply posted", url: `https://x.com${result.path}` };
        }
        if (result.state === "blocked") {
            return { ok: false, words: "X blocked the reply." };
        }
        if (result.state === "unavailable") {
            return { ok: false, words: "Reply not sent. X was too slow, or the account, post or reply box changed." };
        }
        if (result.state === "refused") {
            return { ok: false, words: "Reply not sent. The X browser is in use elsewhere or did not open." };
        }
        return { ok: false, words: "X did not confirm the reply. Check the thread before trying again." };
    };
};
