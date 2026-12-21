import {
    type WalletCardIssueBody,
    type WalletCardIssued,
    WalletCardIssuedSchema,
    type WalletCardRow,
    WalletCardRowSchema,
    type WalletCards,
    WalletCardsSchema,
} from "@intentic/api-contract/ingress";
import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";
import type { Config } from "../../env.config.js";
import type { CliAnswer } from "../../http/cli-answer.js";
import { callPlatform } from "../../system/platform-relay.js";

/* THE PLATFORM'S CARD DOOR (2026-12-21), under this sandbox's connect token (api-contract ingress `walletCard*`). The
 * platform makes a card only against the owner's approval of exactly the purchase (protocol/wallet/wallet-approval.ts subject
 * `card`), answers its details only to this sandbox and only while it is live, and is the one that knows what became of
 * it (the rail tells it). Nothing here decides anything: each call says what the platform said, or why it could not. */

// What one call came back with: the parsed answer; the platform's own refusal, relayed; or no answer at all, which for a
// call that may already have done its work means nobody knows yet (`unreached`).
export type PlatformAnswer<T> =
    | { readonly kind: "ok"; readonly value: T }
    | { readonly kind: "refused"; readonly status: number; readonly message: string }
    | { readonly kind: "unreached"; readonly message: string };

export interface CardPlatform {
    // The rails as they stand for the owner and the cards named, by card id or purchase id; the latest where none is named.
    readonly cards: (ids?: readonly string[]) => Promise<PlatformAnswer<WalletCards>>;
    readonly issue: (body: WalletCardIssueBody) => Promise<PlatformAnswer<WalletCardIssued>>;
    // The card's details where it is live (a Link card once the owner said yes in Link), else the row as it stands.
    readonly credentials: (cardId: string) => Promise<PlatformAnswer<WalletCardIssued>>;
    readonly cancel: (cardId: string) => Promise<PlatformAnswer<WalletCardRow>>;
}

// The platform's refusal in its own words: `{error: "..."}`, `{error: {message}}` or the body as it came, cut short.
const RefusalSchema = z.object({ error: z.union([z.string(), z.object({ message: z.string() }).transform((error) => error.message)]) });
const messageOf = (body: string): string => RefusalSchema.safeParse(parseJsonOr(body, undefined)).data?.error ?? body.slice(0, 300);

// A 5xx is a platform that did not answer for what it did (callPlatform words an unreachable one as 502; the platform
// answers 503 when a purchase's transaction kept conflicting): for an issue call, whether a card exists is not known.
// Anything below is the platform's own answer.
export const answerOf = <T>(answer: CliAnswer, schema: z.ZodType<T>): PlatformAnswer<T> => {
    if (answer.status >= 500) {
        return { kind: "unreached", message: messageOf(answer.body) };
    }
    if (answer.status !== 200) {
        return { kind: "refused", status: answer.status, message: messageOf(answer.body) };
    }
    const parsed = schema.safeParse(parseJsonOr(answer.body, undefined));
    return parsed.success ? { kind: "ok", value: parsed.data } : { kind: "unreached", message: "the platform's answer could not be read" };
};

export const createCardPlatform = (config: Config): CardPlatform => ({
    cards: async (ids) =>
        answerOf(
            await callPlatform(config, { route: "walletCards", input: ids === undefined ? {} : { ids: [...ids] }, unreached: "nothing was read" }),
            WalletCardsSchema,
        ),
    issue: async (body) => answerOf(await callPlatform(config, { route: "walletCardIssue", input: body, unreached: "whether a card was made is not known yet" }), WalletCardIssuedSchema),
    credentials: async (cardId) => answerOf(await callPlatform(config, { route: "walletCardCredentials", input: { cardId }, unreached: "nothing was read" }), WalletCardIssuedSchema),
    cancel: async (cardId) => answerOf(await callPlatform(config, { route: "walletCardCancel", input: { cardId }, unreached: "the card was not cancelled" }), WalletCardRowSchema),
});
