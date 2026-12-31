import { PUSH_LOAN_LIFE_MS, PUSH_LOAN_MAX, type PushLoan } from "@intentic/api-contract/ingress";
import { errorMessage } from "@intentic/base/errors";
import type { WebPushChannel } from "@intentic/sandbox-contract/schemas/push";
// allow(crypto-primitives): Web Push (RFC 8292): VAPID is P-256, which the browsers' push services fix
import { getVapidHeaders } from "web-push";
import type { Services } from "../composition.js";
import { callIngress } from "../system/platform-client.js";
import type { StoredChannel } from "./push-store.js";
import { VAPID_SUBJECT } from "./senders/webpush.js";

/* THE OWNER'S BROWSERS, LENT TO THE PLATFORM (2026-12-31), so it can tell the owner that this sandbox went silent when the
 * sandbox itself cannot (api-contract silence-schemas.ts). Each is lent with an authorization signed here for that push
 * service alone, good for a day; the signing key never leaves. A phone's app registers with the platform itself and needs
 * none. The pass rides the accepted announces (at boot, then hourly), so it has no timer of its own. */

// Lent again well before it runs out, so a sandbox that goes silent leaves most of a day behind.
const RENEW_MS = 6 * 60 * 60_000;
// Short of RFC 8292's limit, for a clock that runs ahead of the push service's.
const SIGNED_FOR_MS = PUSH_LOAN_LIFE_MS - 10 * 60_000;

/** The browsers that are the owner's: registered as them, or by the owner's own tool, which names nobody. */
export const ownersBrowsers = (channels: readonly StoredChannel[], owner: string | undefined): WebPushChannel[] =>
    channels
        .filter((channel): channel is StoredChannel & WebPushChannel => channel.kind === "webpush")
        .filter((channel) => channel.member === undefined || channel.member.toLowerCase() === owner?.toLowerCase())
        .slice(-PUSH_LOAN_MAX);

const loanOf = (channel: WebPushChannel, keys: { readonly publicKey: string; readonly privateKey: string }, now: number): PushLoan => {
    const until = now + SIGNED_FOR_MS;
    const { Authorization: authorization } = getVapidHeaders(
        new URL(channel.endpoint).origin,
        VAPID_SUBJECT,
        keys.publicKey,
        keys.privateKey,
        "aes128gcm",
        Math.floor(until / 1000),
    );
    return { endpoint: channel.endpoint, p256dh: channel.keys.p256dh, auth: channel.keys.auth, authorization, until };
};

interface LoanDeps {
    readonly push: Pick<Services["push"], "keys" | "list">;
    readonly ownerEmail: () => Promise<string | undefined>;
    // The platform's HTTP answer to the whole list.
    readonly lend: (channels: PushLoan[]) => Promise<number>;
    readonly now?: () => number;
}

/**
 * One pass after another: the list goes when it changed or is due again, and an empty one only takes back what was lent.
 * A platform from before the route answers 404 and is not asked again until the next boot.
 */
export const pushLoans = (deps: LoanDeps): (() => Promise<void>) => {
    const now = deps.now ?? Date.now;
    let lent: { readonly names: string; readonly at: number } | undefined;
    let refused = false;
    return async () => {
        if (refused) {
            return;
        }
        const browsers = ownersBrowsers(await deps.push.list(), await deps.ownerEmail());
        const names = browsers.map((browser) => browser.endpoint).join("\n");
        const at = now();
        // The first pass of a boot says an empty list too: an earlier run may have lent what is no longer there.
        const due = lent === undefined || lent.names !== names || (names !== "" && at - lent.at >= RENEW_MS);
        if (!due) {
            return;
        }
        const keys = browsers.length === 0 ? undefined : await deps.push.keys();
        const status = await deps.lend(keys === undefined ? [] : browsers.map((browser) => loanOf(browser, keys, at)));
        refused = status === 404;
        if (status === 200) {
            lent = { names, at };
        }
    };
};

/** Starts the passes for this sandbox; answers the stop. */
export const startPushLoans = ({ config, logger, push, ownerEmail, announcer }: Pick<Services, "config" | "logger" | "push" | "ownerEmail" | "announcer">): (() => void) => {
    const pass = pushLoans({ push, ownerEmail, lend: async (channels) => (await callIngress(config, { route: "pushLoans", input: { channels } })).status });
    let passing: Promise<void> = Promise.resolve();
    return announcer.onAccepted(() => {
        passing = passing.then(pass).catch((error: unknown) => {
            logger.warn({ reason: errorMessage(error) }, "push: this sandbox's browsers could not be lent to the platform; the next announce tries again");
        });
    });
};
