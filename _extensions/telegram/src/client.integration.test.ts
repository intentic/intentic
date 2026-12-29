import { localOnly } from "@intentic/connector-runtime/testing";
import { stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { closeTelegramConnection, FatalTelegramError, openTelegramConnection, telegramConnection } from "./client.js";
import { failed, type FakeTelegram, fakeTelegram, ok } from "./testing.js";

// Whether a bot hears Telegram, by its polls, against the Bot API of testing.ts.

const TOKEN = "***";

let telegram: FakeTelegram;
beforeEach(() => {
    telegram = fakeTelegram();
    stubGlobal("fetch", localOnly(telegram.redirects));
});
afterEach(async () => {
    closeTelegramConnection(TOKEN);
    await telegram.stop();
    unstubAllGlobals();
});

const listening = async () => {
    const connection = await openTelegramConnection(TOKEN);
    const changes: boolean[] = [];
    const lost: Error[] = [];
    connection.listen(
        () => undefined,
        (error) => void lost.push(error),
        () => undefined,
        () => void changes.push(connection.hearing()),
    );
    await waitFor(() => expect(telegram.held).toHaveLength(1));
    return { connection, changes, lost };
};

test("a failed poll is not hearing until the next good one, which is asked for at once, and each turn is told once", async () => {
    const { connection, changes } = await listening();
    telegram.answers = () => failed(502, "Bad Gateway");
    telegram.held[0]?.(failed(502, "Bad Gateway"));
    await waitFor(() => expect(telegram.polls()).toBeGreaterThan(3));
    expect(changes).toEqual([false]);
    telegram.answers = () => undefined;
    // The chat is quiet: a poll held as usual would leave the card on "connecting" for its fifty seconds.
    await waitFor(() => expect(changes).toEqual([false, true]));
    expect(connection.hearing()).toBe(true);
    await waitFor(() => expect(telegram.held).toHaveLength(2));
});

test("a poll that is held long and answers nothing is no change", async () => {
    const { connection, changes } = await listening();
    await Bun.sleep(100);
    expect(connection.hearing()).toBe(true);
    telegram.held[0]?.(ok([]));
    await waitFor(() => expect(telegram.held).toHaveLength(2));
    expect(changes).toEqual([]);
});

test("a token Telegram refuses mid-life takes the bot out of the pool, once", async () => {
    const { changes, lost } = await listening();
    telegram.held[0]?.(failed(401, "Unauthorized"));
    await waitFor(() => expect(lost).toHaveLength(1));
    expect(lost[0]).toBeInstanceOf(FatalTelegramError);
    expect(telegramConnection(TOKEN)).toBeUndefined();
    expect(changes).toEqual([]);
});
