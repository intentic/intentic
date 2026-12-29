// Telegram as far as a bot's polling goes, served on this machine: a poll is held while nothing was written, as Telegram
// holds it, unless it asks for an answer at once. Excluded from the build.

export const ok = (result: unknown): Response => Response.json({ ok: true, result });
// A failure that asks to be tried again soon, so no test waits out the backoff.
export const failed = (code: number, description: string): Response =>
    Response.json({ ok: false, error_code: code, description, parameters: { retry_after: 0.01 } });

export interface FakeTelegram {
    // Where Telegram's own address is answered instead, as the harness of a gateway's process takes it.
    readonly redirects: Readonly<Record<string, string>>;
    // The polls held now, oldest first, each let go with an answer; and how many were asked in all.
    readonly held: ((answer: Response) => void)[];
    readonly polls: () => number;
    // What a call with this bot token is answered in place of the usual; undefined leaves it as usual.
    answers: (botToken: string) => Response | undefined;
    readonly stop: () => Promise<void>;
}

export const fakeTelegram = (): FakeTelegram => {
    const held: ((answer: Response) => void)[] = [];
    let polls = 0;
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => {
            const [, bot = "", method] = new URL(request.url).pathname.split("/");
            const instead = telegram.answers(bot.replace(/^bot/u, ""));
            if (method === "getMe") {
                return instead ?? ok({ id: 123456789, is_bot: true, username: "acme_bot" });
            }
            // SAFETY: the client sends every Bot API call as a JSON object.
            const { timeout, offset } = (await request.json()) as { timeout?: number; offset?: number };
            if (method !== "getUpdates" || offset === -1) {
                return instead ?? ok([]);
            }
            polls += 1;
            return instead ?? (timeout === 0 ? ok([]) : new Promise<Response>((resolve) => void held.push(resolve)));
        },
    });
    const telegram: FakeTelegram = {
        redirects: { "https://api.telegram.org": `http://127.0.0.1:${String(server.port)}` },
        held,
        polls: () => polls,
        answers: () => undefined,
        stop: () => server.stop(true),
    };
    return telegram;
};
