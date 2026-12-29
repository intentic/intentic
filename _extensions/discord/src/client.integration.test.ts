import { waitFor } from "@intentic/testing/bun";
import { discordGatewayState, ensureDiscordClient, liveDiscordClient, releaseDiscordClient, watchDiscordClient } from "./client.js";
import { type FakeDiscord, stubDiscord } from "./testing.js";

// What a bot's connection says of itself, on discord.js's own client against the Discord of testing.ts.

const REJECTED = "Discord rejected the bot token: check the capability's botToken";
const INTENTS = "Discord refused the gateway intents: enable the Message Content privileged intent (Developer Portal → Bot)";
const OUTDATED = (what: string): string =>
    `Discord ended the connection and will not take another like it (${what}): the Discord extension needs an update`;

// Every close code discord.js does not come back from.
const FOR_GOOD: readonly (readonly [number, string])[] = [
    [4004, REJECTED],
    [4010, OUTDATED("InvalidShard 4010")],
    [4011, "Discord wants this bot's connection split up, since it is in too many servers for one: give this sandbox a bot of its own"],
    [4012, OUTDATED("InvalidAPIVersion 4012")],
    [4013, OUTDATED("InvalidIntents 4013")],
    [4014, INTENTS],
];

let discord: FakeDiscord;
beforeEach(() => {
    discord = stubDiscord();
});
afterEach(async () => {
    releaseDiscordClient("token", "listener");
    await discord.stop();
});

const connected = async () => {
    const client = await ensureDiscordClient("token", "listener");
    await waitFor(() => expect(discordGatewayState("token")).toBe("ready"));
    // What the gateway was told, in order: the state at each change, and why the connection was lost.
    const told: (string | Error)[] = [];
    const unwatch = watchDiscordClient(client, {
        onChange: () => void told.push(discordGatewayState("token")),
        onLost: (error) => void told.push(error),
    });
    return { client, told, unwatch };
};

test("a dropped connection is not ready until discord.js has it back, and says so once at each turn", async () => {
    const { client, told } = await connected();
    discord.up = false;
    discord.drop();
    await waitFor(() => expect(told).toEqual(["connecting"]));
    // Refused at least once more meanwhile, which is no news.
    await Bun.sleep(700);
    discord.up = true;
    await waitFor(() => expect(told).toEqual(["connecting", "ready"]), { timeout: 3_000 });
    expect(liveDiscordClient("token")).toBe(client);
});

test.each(FOR_GOOD)(
    "a connection Discord ends with %i is given up with what to do about it, and the next one is a new client",
    async (code, words) => {
        const { client, told } = await connected();
        discord.refuses = () => code;
        discord.drop();
        await waitFor(() => expect(told).toHaveLength(2), { timeout: 3_000 });
        expect(told).toEqual(["connecting", new Error(words)]);
        expect(discordGatewayState("token")).toBe("disconnected");
        releaseDiscordClient("token", "listener");
        discord.refuses = () => undefined;
        expect(await ensureDiscordClient("token", "listener")).not.toBe(client);
        await waitFor(() => expect(discordGatewayState("token")).toBe("ready"));
    },
);

test.each(FOR_GOOD)("a first connect Discord ends with %i fails with the same words", async (code, words) => {
    discord.refuses = () => code;
    await expect(ensureDiscordClient("token", "listener")).rejects.toThrow(words);
    expect(discordGatewayState("token")).toBe("disconnected");
});

test("an answer still being written when Discord ended the connection can be posted through its client after the listener let go", async () => {
    const { client, told } = await connected();
    discord.refuses = () => 4014;
    discord.drop();
    await waitFor(() => expect(told).toHaveLength(2), { timeout: 3_000 });
    releaseDiscordClient("token", "listener");
    await Bun.sleep(50);
    await expect(client.rest.get("/gateway/bot")).resolves.toMatchObject({ shards: 1 });
});

test("a client no longer watched says nothing", async () => {
    const { told, unwatch } = await connected();
    unwatch();
    releaseDiscordClient("token", "listener");
    await Bun.sleep(100);
    expect(told).toEqual([]);
});
