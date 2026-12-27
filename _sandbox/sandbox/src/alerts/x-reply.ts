import { randomUUID } from "node:crypto";
import type { AlertRaise } from "@intentic/sandbox-contract/schemas/alerts";
import { ORPCError } from "@orpc/server";
import type { Page } from "playwright";
import { z } from "zod";
import type { InProcessServer, TurnMounts } from "../agent/tools/turn-mounts.js";
import { ROUTED_BROWSER_SERVER } from "../browser/tools/browser-servers.js";
import { evaluated } from "../browser/tools/evaluate-answer.js";
import type { Services } from "../composition.js";
import type { DeliverAnswer } from "./alerts-store.js";

export interface ReplyDeps {
    readonly turnMounts: Pick<TurnMounts, "holdingIn">;
    readonly capabilities: Pick<Services["capabilities"], "get">;
}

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
const replyOnPage = async (page: Page, { target, me, text }: Reply): Promise<ReplyResult> => {
    const path = target.slice("https://x.com".length);
    const box = page.locator('textarea[aria-label="Post your reply"]');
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

    // A long wait may have idled out the browser. Reopen only on a fresh page. Never type on a redirected one.
    if (text === undefined || page.url() === "about:blank") {
        await page.goto(target, { waitUntil: "domcontentloaded", timeout: 12_000 });
        await box.waitFor({ timeout: 12_000 }).catch(() => undefined);
    }
    if (await blocked()) {
        return { state: "blocked" };
    }
    if (!(await matches(""))) {
        return { state: "unavailable" };
    }
    const composer = box.locator("xpath=ancestor::*[.//button[normalize-space(.)='Reply']][1]");
    const button = composer.getByRole("button", { name: "Reply", exact: true });
    if ((await button.count()) !== 1) {
        return { state: "unavailable" };
    }
    if (text === undefined) {
        return { state: "ready" };
    }

    const before = await page.locator(`article a[href^="/${me}/status/" i]`).evaluateAll((anchors) => anchors.map((a) => a.getAttribute("href")));
    await box.pressSequentially(text, { timeout: 4_000 });
    if (!(await matches(text))) {
        return { state: "unavailable" };
    }
    await button.click({ timeout: 2_000 });
    // Confirm only a new post by this account with the complete reply. A missing receipt never triggers another click.
    const receipt = await page
        .waitForFunction(
            (expected) => {
                if (location.origin !== "https://x.com" || location.pathname.toLowerCase() !== expected.path.toLowerCase()) {
                    return false;
                }
                for (const article of document.querySelectorAll("article")) {
                    const href = article.querySelector(`a[href^="/${expected.me}/status/" i]`)?.getAttribute("href");
                    if (
                        href &&
                        !expected.before.includes(href) &&
                        /^\/\w+\/status\/\d+$/u.test(href) &&
                        article.querySelector<HTMLElement>("div[lang]")?.innerText === expected.text
                    ) {
                        return href;
                    }
                }
                return false;
            },
            { before, me, path, text },
            { timeout: 7_000 },
        )
        .catch(() => undefined);
    const permalink = await receipt?.jsonValue();
    await receipt?.dispose();
    if (!permalink) {
        return { state: (await blocked()) ? "blocked" : "unconfirmed" };
    }
    return { state: "posted", path: permalink };
};

const run = async (router: InProcessServer, account: string, reply: Reply): Promise<ReplyResult> => {
    const code = `async (page) => (${replyOnPage.toString()})(page, ${JSON.stringify(reply)})`;
    const answer = await router.handle(
        {
            jsonrpc: "2.0",
            id: randomUUID(),
            method: "tools/call",
            params: { name: "browser_run_code_unsafe", arguments: { account, code } },
        },
        AbortSignal.timeout(40_000),
    );
    const result = evaluated(answer ?? {});
    return Result.parse("value" in result ? result.value : undefined);
};

export const prepareXReply = async (
    { turnMounts, capabilities }: ReplyDeps,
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
    const ready = await run(browser.router, account, { target, me }).catch(() => undefined);
    if (ready?.state !== "ready") {
        throw new ORPCError("CONFLICT", {
            message: ready?.state === "blocked" ? "X blocked the reply." : "Could not verify the X account, post and empty reply box.",
        });
    }
    return async (text) => {
        if (turn.mounted().get(ROUTED_BROWSER_SERVER) !== browser) {
            return { ok: false, words: "The X session ended before the reply could be sent." };
        }
        const result = await run(browser.router, account, { target, me, text });
        if (result.state === "posted" && result.path?.toLowerCase().startsWith(`/${me}/status/`) && /^\/\w+\/status\/\d+$/u.test(result.path)) {
            return { ok: true, words: "Reply posted", url: `https://x.com${result.path}` };
        }
        if (result.state === "blocked") {
            return { ok: false, words: "X blocked the reply." };
        }
        if (result.state === "unavailable") {
            return { ok: false, words: "Reply not sent. The account, post or reply box changed." };
        }
        return { ok: false, words: "X did not confirm the reply. Check the thread before trying again." };
    };
};
