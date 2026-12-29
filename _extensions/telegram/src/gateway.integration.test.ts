import { type GatewayRun, runGateway } from "@intentic/connector-runtime/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { failed, type FakeTelegram, fakeTelegram } from "./testing.js";

// The gateway's own process against a Telegram served here: what the owner's card shows while Telegram comes and goes.

const ENTRY = new URL("./gateway.ts", import.meta.url);

let telegram: FakeTelegram;
let gateway: GatewayRun | undefined;
beforeEach(() => {
    telegram = fakeTelegram();
});
afterEach(async () => {
    await gateway?.stop();
    await telegram.stop();
});

test("the card follows the bot's polls: failing, back, refused for good, and back with a token of the owner's", async () => {
    gateway = await runGateway({ provider: "telegram", entry: ENTRY, config: { botToken: "first" }, redirects: telegram.redirects });
    const { phases, failures, reconcile, save } = gateway;
    await waitFor(() => expect(telegram.held).toHaveLength(1), SETTLES);
    await waitFor(() => expect(phases).toEqual(["ready"]), SETTLES);

    telegram.held[0]?.(failed(502, "Bad Gateway"));
    await waitFor(() => expect(phases).toEqual(["ready", "connecting", "ready"]), SETTLES);
    expect(failures).toEqual([]);
    await waitFor(() => expect(telegram.held).toHaveLength(2), SETTLES);

    let refused = 0;
    telegram.answers = (token) => {
        if (token !== "first") {
            return undefined;
        }
        refused += 1;
        return failed(401, "Unauthorized");
    };
    telegram.held[1]?.(failed(401, "Unauthorized"));
    await waitFor(() => expect(phases.at(-1)).toBe("disconnected"), SETTLES);
    expect(failures).toEqual(["Telegram rejected the bot token (Unauthorized): paste a fresh token from @BotFather on the Telegram capability"]);
    // The held poll was the last call with that token: the backoff asks nothing more.
    await reconcile();
    expect(refused).toBe(0);

    await save({ botToken: "second" });
    await waitFor(() => expect(phases.at(-1)).toBe("ready"), SETTLES);
});
