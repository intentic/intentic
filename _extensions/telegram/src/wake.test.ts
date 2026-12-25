import { waitFor } from "@intentic/testing/bun";
import { ALLOWED_UPDATES } from "./client.js";
import { judgeWakeCall, type Parked, type ParkedDocument, parkBeforeSleep, webhookSecret, wakeWebhooks } from "./wake.js";

// Hosted sleep's webhook (wake.ts) with the Bot API stood in for: what the before-sleep hook asks Telegram, what a start
// clears (only this sandbox's own webhook), and how the wake door tells Telegram's deliveries from anyone else's calls.

const TOKEN = "123456789:AAH-first-secret-part";
const OTHER = "987654321:BBX-second-secret-part";
const WAKE_URL = "https://sbx.example.test/door/intentic.telegram/wake?wake=s3cret";
const DOOR = "https://sbx.example.test/door/intentic.telegram/wake";

const memoryDocument = (initial: Parked = {}): ParkedDocument & { readonly stored: () => Parked } => {
    let stored = initial;
    return {
        read: async () => stored,
        update: async (change) => {
            stored = change(stored);
            return stored;
        },
        stored: () => stored,
    };
};

interface Called {
    readonly method: string;
    readonly body: object | undefined;
}

// One bot as the Bot API answers it: an answer per method (one that throws is Telegram refusing), every call recorded.
const bot = (botToken: string, answers: Readonly<Record<string, (body: object | undefined) => object | boolean>> = {}) => {
    const calls: Called[] = [];
    return {
        botToken,
        username: "acme_bot",
        calls,
        call: async <T>(method: string, body?: object): Promise<T> => {
            calls.push({ method, body });
            // SAFETY: each test answers a method with the shape that method's caller reads.
            return (answers[method]?.(body) ?? true) as T;
        },
    };
};

const log = { info: () => undefined, warn: () => undefined };

describe("the secret a wake webhook carries", () => {
    test("is one Telegram accepts, and tells its delivery for this sandbox's bot from everything else", () => {
        expect(webhookSecret(TOKEN)).toMatch(/^123456789_[A-Za-z0-9_-]{1,240}$/u);
        const tokens = [TOKEN, OTHER];
        const judged = (presented: string | null) => judgeWakeCall(presented, tokens);
        expect([webhookSecret(TOKEN), webhookSecret(OTHER)].map(judged)).toEqual(["ours", "ours"]);
        // The bot's id with a secret its token did not make: a guess, or a webhook set under a token since replaced.
        expect([webhookSecret("123456789:a-replaced-token"), "123456789_guessed"].map(judged)).toEqual(["wrong", "wrong"]);
        expect(judged(webhookSecret("555:a-removed-bot"))).toBe("gone");
        expect([null, "", "not ours at all"].map(judged)).toEqual(["stranger", "stranger", "stranger"]);
    });
});

describe("before a hosted sleep", () => {
    test("each bot is pointed at the wake door with its secret and the updates the poll asks for, written down first", async () => {
        const parked = memoryDocument();
        const recordedWhenAsked: Parked[] = [];
        const first = bot(TOKEN, {
            setWebhook: () => {
                recordedWhenAsked.push(parked.stored());
                return true;
            },
        });
        const second = bot(OTHER, {
            setWebhook: () => {
                throw new Error("telegram 502: Bad Gateway");
            },
        });
        await wakeWebhooks({ parked, wakeUrl: async () => WAKE_URL, log }).park([first, second]);
        expect(first.calls).toEqual([{ method: "setWebhook", body: { url: WAKE_URL, secret_token: webhookSecret(TOKEN), allowed_updates: ALLOWED_UPDATES } }]);
        expect(second.calls).toEqual([{ method: "setWebhook", body: { url: WAKE_URL, secret_token: webhookSecret(OTHER), allowed_updates: ALLOWED_UPDATES } }]);
        expect(recordedWhenAsked).toEqual([{ "123456789": DOOR, "987654321": DOOR }]);
        // The door is written down without the wake secret in its query.
        expect(JSON.stringify(parked.stored())).not.toContain("s3cret");
    });

    test("the polls stop before any bot is pointed at the door, and nothing opens again until the sleep has had its time", async () => {
        const order: string[] = [];
        let told: ((notice: { readonly deadline: number }) => Promise<void> | void) | undefined;
        const sleep = {
            beforeSleep: (handler: NonNullable<typeof told>) => {
                told = handler;
                return { dispose: () => undefined };
            },
        };
        const park = async (bots: readonly { readonly botToken: string }[]): Promise<void> => void order.push(...bots.map(({ botToken }) => `park ${botToken}`));
        const asleep = parkBeforeSleep(sleep, { park }, { bots: () => [bot(TOKEN), bot(OTHER)], close: (botToken) => void order.push(`close ${botToken}`) }, 50);
        expect(asleep()).toBe(false);
        await told?.({ deadline: Date.now() });
        expect(order).toEqual([`close ${TOKEN}`, `close ${OTHER}`, `park ${TOKEN}`, `park ${OTHER}`]);
        expect(asleep()).toBe(true);
        // Still awake well past the deadline: the sleep never came, so the gateway polls again (and clears the webhook).
        await waitFor(() => expect(asleep()).toBe(false));
    });
});

describe("before a bot's first poll", () => {
    const LOOK = ["getWebhookInfo"];
    const CLEAR = ["getWebhookInfo", "deleteWebhook"];
    const THEIRS = "https://hooks.example.com/telegram";

    test.each<[string, { stored: Parked; at: string; conflict: boolean }, boolean, string[]]>([
        ["a bot never pointed at the door is asked nothing", { stored: {}, at: WAKE_URL, conflict: false }, false, []],
        // The wake secret in the query may since have been minted again: the door is what makes it this sandbox's.
        ["this sandbox's own webhook is deleted and the queue polled", { stored: { "123456789": DOOR }, at: `${DOOR}?wake=minted-again`, conflict: false }, true, CLEAR],
        ["someone else's is never cleared", { stored: { "123456789": DOOR }, at: THEIRS, conflict: false }, false, LOOK],
        ["one already gone still polls the queue the bot slept with", { stored: { "123456789": DOOR }, at: "", conflict: false }, true, LOOK],
        ["a 409 from this sandbox's own clears it even with nothing written down", { stored: {}, at: WAKE_URL, conflict: true }, true, CLEAR],
        ["a 409 from anyone else's leaves it", { stored: {}, at: THEIRS, conflict: true }, false, LOOK],
    ])("%s", async (_, { stored, at, conflict }, polled, asked) => {
        const parked = memoryDocument(stored);
        const one = bot(TOKEN, { getWebhookInfo: () => ({ url: at }) });
        expect(await wakeWebhooks({ parked, wakeUrl: async () => WAKE_URL, log }).reclaim(TOKEN, one.call, conflict)).toBe(polled);
        expect(one.calls.map(({ method }) => method)).toEqual(asked);
        // What Telegram queued is what the sandbox slept through.
        expect(one.calls.find(({ method }) => method === "deleteWebhook")?.body ?? { drop_pending_updates: false }).toEqual({ drop_pending_updates: false });
        expect(parked.stored()).toEqual({});
    });
});

test("a sandbox with no wake URL (on somebody's own computer) points no bot anywhere, and has no webhook of its own", async () => {
    const one = bot(TOKEN);
    const wake = wakeWebhooks({ parked: memoryDocument(), wakeUrl: () => Promise.reject(new Error("no public address")), log });
    await wake.park([one]);
    expect(await wake.reclaim(TOKEN, one.call, true)).toBe(false);
    expect(one.calls).toEqual([]);
});
