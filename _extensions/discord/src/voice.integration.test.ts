import { tmpdir } from "node:os";
import * as voice from "@discordjs/voice";
import type { GatewayCtx } from "@intentic/connector-runtime";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { GatewayOpcodes } from "discord.js";
import { discordGatewayState, ensureDiscordClient, liveDiscordClient, releaseDiscordClient, watchDiscordClient } from "./client.js";
import { type FakeDiscord, stubDiscord, VOICE_CHANNEL } from "./testing.js";

// A call shares the bot's one client with the text listener: what the listener learns of the connection, and does about
// it, leaves the call alone. The call is discord.js's and @discordjs/voice's own up to Discord's voice servers, which are
// not stood in for: waiting for them is what the mock leaves out.
jest.doMock("@discordjs/voice", () => ({ ...voice, entersState: async (connection: unknown) => connection }));
const { activeVoiceSession, joinVoice, leaveVoice } = await import("./voice.js");

let discord: FakeDiscord;
beforeEach(() => {
    discord = stubDiscord();
});
afterEach(async () => {
    await leaveVoice();
    releaseDiscordClient("token", "listener");
    await discord.stop();
});

// The channel each voice request of the bot named: joining names it, leaving names none.
const voiceRequests = () => discord.packets.filter(({ op }) => op === GatewayOpcodes.VoiceStateUpdate).map(({ d }) => d?.channel_id);

// The listener's client with a call on it, watched as the gateway watches it.
const inCall = async () => {
    const client = await ensureDiscordClient("token", "listener");
    await waitFor(() => expect(discordGatewayState("token")).toBe("ready"));
    const told: (string | Error)[] = [];
    watchDiscordClient(client, { onChange: () => void told.push(discordGatewayState("token")), onLost: (error) => void told.push(error) });
    const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const ctx = unstubbed<GatewayCtx>("ctx", {
        log,
        workspaceRoot: tmpdir(),
        daemon: unstubbed<GatewayCtx["daemon"]>("daemon", { transcribe: async () => "" }),
    });
    expect(await joinVoice(ctx, VOICE_CHANNEL, { provider: "discord", botToken: "token" })).toStartWith("Joined #standup");
    await waitFor(() => expect(voiceRequests()).toEqual([VOICE_CHANNEL]));
    return { client, told, call: voice.getVoiceConnection("10"), destroyed: jest.spyOn(client, "destroy") };
};

test("a call rides out a dropped connection: nothing leaves the channel or lets go of the client", async () => {
    const { client, told, call, destroyed } = await inCall();
    const before = call?.state.status;
    discord.drop();
    await waitFor(() => expect(told).toEqual(["connecting", "ready"]), { timeout: 3_000 });
    expect(call?.state.status).toBe(before);
    expect(activeVoiceSession()?.channelName).toBe("standup");
    expect(voiceRequests()).toEqual([VOICE_CHANNEL]);
    expect(destroyed).not.toHaveBeenCalled();
    expect(liveDiscordClient("token")).toBe(client);
});

test("a token that dies mid-call takes the listener's client only: the call keeps its own until it is left, and leaving does not touch the next one", async () => {
    const { client, told, destroyed } = await inCall();
    discord.refuses = () => 4004;
    discord.drop();
    await waitFor(() => expect(told).toHaveLength(2), { timeout: 3_000 });
    // What the gateway does with a dead slot, and once the backoff is over.
    releaseDiscordClient("token", "listener");
    discord.refuses = () => undefined;
    const next = await ensureDiscordClient("token", "listener");
    await waitFor(() => expect(discordGatewayState("token")).toBe("ready"));
    expect(next).not.toBe(client);
    expect(destroyed).not.toHaveBeenCalled();
    expect(activeVoiceSession()?.channelName).toBe("standup");

    expect(await leaveVoice()).toStartWith("Left #standup");
    expect(destroyed).toHaveBeenCalledTimes(1);
    expect(discordGatewayState("token")).toBe("ready");
});
