import { waitFor } from "@intentic/testing/bun";
import { closeTelegramConnection, FatalTelegramError, openTelegramConnection, telegramConnection } from "./client.js";

// Whether a bot hears Telegram, by its polls, against a Bot API served here and redirected at `fetch`: a poll is held
// while nothing was written, as Telegram holds it, unless it asks for an answer at once.

const TOKEN = "***";

const ok = (result: unknown): Response => Response.json({ ok: true, result });
// A failure that asks to be tried again soon, so no test waits out the backoff.
const failed = (code: number, description: string): Response =>
    Response.json({ ok: false, error_code: code, description, parameters: { retry_after: 0.01 } });

let server: ReturnType<typeof Bun.serve> | undefined;

const listening = async () => {
    // Polls Telegram holds now, each let go with an answer; and what every poll is answered instead while it is set.
    const held: ((answer: Response) => void)[] = [];
    const state: { polls: number; down?: () => Response } = { polls: 0 };
    server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => {
            const method = new URL(request.url).pathname.split("/").at(-1);
            if (method === "getMe") {
                return ok({ id: 123456789, is_bot: true, username: "acme_bot" });
            }
            // SAFETY: the client sends every Bot API call as a JSON object.
            const { timeout, offset } = (await request.json()) as { timeout: number; offset?: number };
            if (offset === -1) {
                return ok([]);
            }
            state.polls += 1;
            if (state.down !== undefined) {
                return state.down();
            }
            return timeout === 0 ? ok([]) : new Promise<Response>((resolve) => void held.push(resolve));
        },
    });
    const origin = `http://127.0.0.1:${String(server.port)}`;
    const realFetch = globalThis.fetch;
    jest.spyOn(globalThis, "fetch").mockImplementation(
        Object.assign((url: RequestInfo | URL, init?: RequestInit) => realFetch(String(url).replace("https://api.telegram.org", origin), init), {
            preconnect: realFetch.preconnect,
        }),
    );
    const connection = await openTelegramConnection(TOKEN);
    const changes: boolean[] = [];
    const lost: Error[] = [];
    connection.listen(
        () => undefined,
        (error) => void lost.push(error),
        () => undefined,
        () => void changes.push(connection.hearing()),
    );
    await waitFor(() => expect(held).toHaveLength(1));
    return { connection, held, state, changes, lost };
};

afterEach(async () => {
    closeTelegramConnection(TOKEN);
    await server?.stop(true);
    jest.restoreAllMocks();
});

test("a failed poll is not hearing until the next good one, which is asked for at once, and each turn is told once", async () => {
    const { connection, held, state, changes } = await listening();
    state.down = () => failed(502, "Bad Gateway");
    held[0]?.(failed(502, "Bad Gateway"));
    await waitFor(() => expect(state.polls).toBeGreaterThan(3));
    expect(changes).toEqual([false]);
    delete state.down;
    // The chat is quiet: a poll held as usual would leave the card on "connecting" for its fifty seconds.
    await waitFor(() => expect(changes).toEqual([false, true]));
    expect(connection.hearing()).toBe(true);
    await waitFor(() => expect(held).toHaveLength(2));
});

test("a poll that is held long and answers nothing is no change", async () => {
    const { connection, held, changes } = await listening();
    await Bun.sleep(100);
    expect(connection.hearing()).toBe(true);
    held[0]?.(ok([]));
    await waitFor(() => expect(held).toHaveLength(2));
    expect(changes).toEqual([]);
});

test("a token Telegram refuses mid-life takes the bot out of the pool, once", async () => {
    const { held, changes, lost } = await listening();
    held[0]?.(failed(401, "Unauthorized"));
    await waitFor(() => expect(lost).toHaveLength(1));
    expect(lost[0]).toBeInstanceOf(FatalTelegramError);
    expect(telegramConnection(TOKEN)).toBeUndefined();
    expect(changes).toEqual([]);
});
