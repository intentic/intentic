import { waitFor } from "@intentic/testing/bun";
import { closeTelegramConnection, FatalTelegramError, openTelegramConnection, type TelegramConnection } from "./client.js";

// Where a connection's polling starts, with the Bot API stood in for at `fetch`: from now, as ever, unless the bot slept
// pointed at the sandbox's wake door, when Telegram's queue is what arrived meanwhile; and a 409 at start is fatal only
// when the webhook behind it is not this sandbox's own.

const TOKEN = "123456789:AAH-first-secret-part";

interface Called {
    readonly method: string;
    readonly body: Record<string, unknown>;
}

const ok = (result: unknown): Response => Response.json({ ok: true, result });
const refused = (code: number, description: string): Response => Response.json({ ok: false, error_code: code, description });

// The Bot API: an answer per method, `getMe` a bot with a username by default, and a long poll held until it is aborted.
const telegram = (answers: Readonly<Record<string, (body: Record<string, unknown>) => Response>> = {}): Called[] => {
    const calls: Called[] = [];
    jest.spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
            async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
                const method = String(url).split("/").at(-1) ?? "";
                // SAFETY: the client sends every Bot API call as a JSON object.
                const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
                calls.push({ method, body });
                if (method === "getUpdates" && body["timeout"] !== 0) {
                    return new Promise<Response>((_resolve, reject) => {
                        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
                    });
                }
                const answer = answers[method] ?? (method === "getMe" ? () => ok({ id: 123456789, is_bot: true, username: "acme_bot" }) : () => ok(true));
                return answer(body);
            },
            { preconnect: fetch.preconnect },
        ),
    );
    return calls;
};

// The first long poll once `connection` is listening.
const firstPoll = async (connection: TelegramConnection, calls: readonly Called[]): Promise<Record<string, unknown> | undefined> => {
    connection.listen(
        () => undefined,
        () => undefined,
        () => undefined,
        () => undefined,
    );
    const polled = () => calls.find(({ method, body }) => method === "getUpdates" && body["timeout"] !== 0)?.body;
    await waitFor(() => expect(polled()).not.toBeUndefined());
    return polled();
};

afterEach(() => {
    closeTelegramConnection(TOKEN);
    jest.restoreAllMocks();
});

test("a start skips what Telegram held before it; a bot that slept pointed at the wake door polls that queue instead", async () => {
    const calls = telegram({ getUpdates: () => ok([{ update_id: 41 }]) });
    expect(await firstPoll(await openTelegramConnection(TOKEN, { reclaim: async () => false }), calls)).toMatchObject({ offset: 42 });
    closeTelegramConnection(TOKEN);
    calls.length = 0;
    expect(await firstPoll(await openTelegramConnection(TOKEN, { reclaim: async () => true }), calls)).not.toHaveProperty("offset");
});

test("a 409 from this sandbox's own webhook is cleared and the queue polled; from anyone else's it is fatal", async () => {
    const calls = telegram({ getUpdates: () => refused(409, "Conflict: can't use getUpdates method while webhook is active") });
    // Only the refusal, never the start itself, says a webhook is set.
    expect((await openTelegramConnection(TOKEN, { reclaim: async (_call, conflict) => conflict })).username).toBe("acme_bot");
    expect(calls.map(({ method }) => method)).toEqual(["getMe", "getUpdates"]);
    closeTelegramConnection(TOKEN);
    await expect(openTelegramConnection(TOKEN, { reclaim: async () => false })).rejects.toBeInstanceOf(FatalTelegramError);
});
