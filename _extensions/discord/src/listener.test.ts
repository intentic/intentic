import { GatewayRefusal } from "@intentic/connector-runtime";
import { type Client, DiscordAPIError, type Message } from "discord.js";
import { clientLookup, deliverToChannel, type DispatchedMessage, payloadOf, presserOf, restLookup, toHistory } from "./listener.js";

test("toHistory turns a newest-first fetch into chronological order and flags our own bots", () => {
    // SAFETY: only the fields toHistory reads.
    const msg = (minute: string, id: string): Message =>
        ({ author: { id, username: id }, content: minute, createdAt: new Date(`2026-07-08T13:${minute}:00.000Z`) }) as unknown as Message;
    const history = toHistory([msg("35", "bot"), msg("34", "u1")], new Set(["bot"]));
    expect(history).toEqual([
        { author: { id: "u1", name: "u1" }, content: "34", timestamp: "2026-07-08T13:34:00.000Z" },
        { author: { id: "bot", name: "bot" }, content: "35", timestamp: "2026-07-08T13:35:00.000Z", self: true },
    ]);
});

/* DELIVERY: a bot Discord says cannot see the channel is passed over, while an outage is not an answer about the channel
 * at all and must not read as "no bot can post in this channel". */
const apiError = (status: number, message: string) => new DiscordAPIError({ code: 50001, message }, 50001, status, "GET", "/channels/c1", { body: undefined, files: undefined });

// One bot by its connected client or by its token alone: what looking the channel up answers, and what it posted there.
const byClient = (channel: () => Promise<unknown>) => clientLookup({ channels: { fetch: channel } } as unknown as Client);
const recording = (sent: string[]) => async () => ({ guildId: "g1", send: async (content: string) => ({ id: `m${sent.push(content)}` }) });
const byToken = (channel: () => Promise<unknown>, sent: string[]) =>
    restLookup({ get: channel, post: async (_route, options) => ({ id: `m${sent.push((options as { body: { content: string } }).body.content)}` }) });
const blind = () => Promise.reject(apiError(403, "Missing Access"));

test("a delivery goes through the first bot that can see the channel, spilled past Discord's ceiling and linked by its first message", async () => {
    const sent: string[] = [];
    expect(await deliverToChannel([byClient(blind), byClient(recording(sent))], "c1", `${"a".repeat(2_000)}b`)).toEqual({ url: "https://discord.com/channels/g1/c1/m1" });
    expect(sent).toEqual(["a".repeat(2_000), "b"]);
});

test("with no client connected it goes over the bot token's REST handle", async () => {
    const sent: string[] = [];
    const sees = byToken(async () => ({ id: "c1", guild_id: "g7" }), sent);
    expect(await deliverToChannel([byToken(blind, sent), sees], "c1", "approved post")).toEqual({ url: "https://discord.com/channels/g7/c1/m1" });
    expect(sent).toEqual(["approved post"]);
});

test("what kept a delivery from going is said: no bot, none that sees the channel, Discord's own refusal, or an outage", async () => {
    await expect(deliverToChannel([], "c1", "hi")).rejects.toThrow("Discord isn't connected in this workspace");
    await expect(deliverToChannel([byClient(blind)], "c1", "hi")).rejects.toThrow(new GatewayRefusal("no connected Discord bot can post in this channel"));
    const refusing = byClient(async () => ({ guildId: "g1", send: () => Promise.reject(apiError(403, "Missing Permissions")) }));
    await expect(deliverToChannel([refusing], "c1", "hi")).rejects.toThrow(new GatewayRefusal("Discord refused the message (HTTP 403): Missing Permissions"));
    await expect(deliverToChannel([byClient(() => Promise.reject(new Error("connect ETIMEDOUT")))], "c1", "hi")).rejects.toThrow("connect ETIMEDOUT");
});

const discordMessage = (over: Partial<DispatchedMessage> = {}): DispatchedMessage => ({
    id: "m1",
    guildId: "g1",
    content: "<@111> can you look at the build?",
    createdAt: new Date("2026-10-13T03:00:00.000Z"),
    author: { id: "u1", username: "alice" },
    member: { roles: { cache: new Map([["r-staff", { id: "r-staff" }]]) } },
    attachments: { size: 0, map: () => [] },
    ...over,
});

test("the daemon is told where a message belongs, its sender's roles, and whether it is for us", () => {
    const history = [{ author: { id: "u2", name: "bob" }, content: "earlier", timestamp: "t" }];
    expect(payloadOf(discordMessage(), { addressed: true, channelId: "c1", room: "c1", thread: "m1" }, history)).toEqual({
        provider: "discord",
        type: "message",
        id: "m1",
        channelId: "c1",
        thread: "m1",
        mentioned: true,
        author: { id: "u1", name: "alice", groups: ["r-staff"] },
        content: "<@111> can you look at the build?",
        timestamp: "2026-10-13T03:00:00.000Z",
        history,
        extra: { guildId: "g1" },
    });
    const files = [{ name: "trace.txt", url: "https://cdn.discordapp.com/a/trace.txt" }];
    const direct = payloadOf(discordMessage({ guildId: null, member: null, attachments: { size: 1, map: (each) => files.map(each) } }), { addressed: false, channelId: "c1", room: "c1" }, undefined);
    expect(direct).not.toHaveProperty("mentioned");
    expect(direct).toMatchObject({ author: { id: "u1", name: "alice" }, extra: { attachments: files } });
});

test("whoever presses Stop is named by id, with their roles and the server's own as groups, from either member form", () => {
    const user = { id: "u1", username: "mark" };
    const named = { id: "u1", name: "mark", groups: ["g1", "r-dev"] };
    // An interaction's raw member lists role ids; a cached one keeps them in its role cache.
    expect(presserOf({ user, member: { roles: ["r-dev"] }, guildId: "g1" })).toEqual(named);
    expect(presserOf({ user, member: { roles: { cache: { keys: () => ["g1", "r-dev"] } } }, guildId: "g1" })).toEqual(named);
    expect(presserOf({ user, member: null, guildId: null })).toEqual({ id: "u1", name: "mark" });
});
