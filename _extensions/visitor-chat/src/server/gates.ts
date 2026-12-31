import { createHash, timingSafeEqual } from "node:crypto";
import type { PublicRouteVerification } from "@intentic/extension-api";
import type { WebchatConfig, WebchatMessage } from "@intentic/sandbox-contract/schemas/automations";
import type { Refusal } from "../widget-wire.js";
import type { Chat } from "./chats.js";
import { resolveVisitor, SignInRequired, type VerifyIdToken, type VisitorIdentity } from "./identity.js";
import { usableAntiBot } from "./public-config.js";
import type { TurnstileVerify } from "./turnstile.js";
import type { VisitorThread } from "./visitors/thread.js";

// THE CHAT'S OWN GATES, which every route a visitor reaches (door.ts) opens with: who may write, whose conversation it is,
// and the bot check a new one clears once, by its first message or by a file sent before it.

/** One shape for every refusal: the sentence an older widget shows as it is, and what a newer one has its own words for. */
export const refused = (error: string, status: number, more: Omit<Refusal, `error`> = {}): Response => {
    const body: Refusal = { error, ...more };
    return Response.json(body, { status });
};

export const hashOf = (key: string): string => createHash(`sha256`).update(key).digest(`hex`);

/** Whether this browser is the one the thread belongs to: the first key it was written with, and nobody's until there is one. */
export const isTheirs = (thread: Pick<VisitorThread, `keyHash`> | undefined, key: string | undefined): boolean =>
    thread?.keyHash === undefined || (key !== undefined && timingSafeEqual(Buffer.from(thread.keyHash), Buffer.from(hashOf(key))));

export const visitorOf = async (verify: VerifyIdToken, config: WebchatConfig, body: Pick<WebchatMessage, `idToken` | `displayName`>): Promise<VisitorIdentity | Response> => {
    try {
        return await resolveVisitor(verify, config, body);
    } catch (error) {
        if (error instanceof SignInRequired) {
            return refused(`sign in to continue`, 401, { code: `signin` });
        }
        throw error;
    }
};

// How long a check passed by a file stands for the message it is on.
const PASSED_FOR_MS = 60 * 60 * 1000;

export interface BotCheck {
    /**
     * Whether a new thread clears the chat's bot check: a proof of work the door verified, signed to this very thread, or a
     * Turnstile token Cloudflare accepts for the chat's own site. Passed once, it stands for the thread's next hour, since a
     * token is good once and the file that spent it comes before its message.
     */
    readonly passed: (chat: Chat, thread: string, body: Pick<WebchatMessage, `conversationId` | `turnstileToken`>, verified: PublicRouteVerification) => Promise<boolean>;
}

export const botCheck = (verifyTurnstile: TurnstileVerify, log: (message: string) => void, now: () => number): BotCheck => {
    const until = new Map<string, number>();
    const check = async (chat: Chat, body: Pick<WebchatMessage, `conversationId` | `turnstileToken`>, verified: PublicRouteVerification): Promise<boolean> => {
        switch (usableAntiBot(chat.config)) {
            case `off`:
                return true;
            case `pow`:
                return verified.proofOfWork?.caller === body.conversationId;
            case `turnstile`: {
                const secret = chat.config.turnstileSecret;
                if (body.turnstileToken === undefined || secret === undefined) {
                    return false;
                }
                return verifyTurnstile(secret, body.turnstileToken, verified.remoteIp).catch((error: Error) => {
                    // Cloudflare not answering is no proof the visitor is a person: refused, and said for the owner.
                    log(`a visitor's Turnstile check did not answer: ${error.message}`);
                    return false;
                });
            }
        }
    };
    return {
        passed: async (chat, thread, body, verified) => {
            for (const [id, end] of until) {
                if (end <= now()) {
                    until.delete(id);
                }
            }
            if (until.has(thread)) {
                return true;
            }
            const passes = await check(chat, body, verified);
            if (passes && usableAntiBot(chat.config) !== `off`) {
                until.set(thread, now() + PASSED_FOR_MS);
            }
            return passes;
        },
    };
};
