import { type GatewayRun, runGateway } from "@intentic/connector-runtime/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { type FakeDiscord, fakeDiscord } from "./testing.js";

// The gateway's own process against a Discord served here: what the owner's card shows while Discord comes and goes.

const ENTRY = new URL("./gateway.ts", import.meta.url);
const AUTHENTICATION_FAILED = 4004;

let discord: FakeDiscord;
let gateway: GatewayRun | undefined;
beforeEach(() => {
    discord = fakeDiscord();
});
afterEach(async () => {
    await gateway?.stop();
    await discord.stop();
});

test("the card follows the bot's connection: away, back, refused for good, and back with a token of the owner's", async () => {
    gateway = await runGateway({ provider: "discord", entry: ENTRY, config: { botToken: "first" }, redirects: discord.redirects });
    const { phases, failures, reconcile, save } = gateway;
    await waitFor(() => expect(phases.at(-1)).toBe("ready"), SETTLES);

    discord.up = false;
    discord.drop();
    await waitFor(() => expect(phases.at(-1)).toBe("connecting"), SETTLES);
    discord.up = true;
    await waitFor(() => expect(phases.at(-1)).toBe("ready"), SETTLES);
    expect(failures).toEqual([]);

    discord.refuses = (token) => (token === "first" ? AUTHENTICATION_FAILED : undefined);
    discord.drop();
    await waitFor(() => expect(phases.slice(-2)).toEqual(["connecting", "disconnected"]), SETTLES);
    expect(failures).toEqual(["Discord rejected the bot token: check the capability's botToken"]);
    // The start, the reconnect and the refusal; the backoff tries nothing more.
    expect(discord.sockets).toHaveLength(3);
    await reconcile();
    expect(discord.sockets).toHaveLength(3);

    await save({ botToken: "second" });
    await waitFor(() => expect(phases.at(-1)).toBe("ready"), SETTLES);
});
