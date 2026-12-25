import { type CliIo, runVoiceCli } from "./cli.js";

// What an agent sees from `discord-voice …`: stdout only (it drops stderr) and an exit code that never reads a failure as
// an answer.
const run = async (argv: readonly string[], over: Partial<CliIo> = {}) => {
    const out: string[] = [];
    const sent: [string, unknown][] = [];
    const code = await runVoiceCli(argv, {
        gatewayUrl: async () => "http://gw",
        fetch: async (url, init) => {
            sent.push([url, init.body]);
            return new Response("ok");
        },
        write: (text) => void out.push(text),
        stdin: async () => "It's \"done\",\nshipped.\n",
        ...over,
    });
    return { code, out: out.join(""), sent };
};

test.each([
    [["join", "123"], "/voice/join", { channelId: "123" }],
    [["say", "Deploying", "now."], "/voice/say", { text: "Deploying now." }],
    [["say", "-"], "/voice/say", { text: 'It\'s "done",\nshipped.' }],
    [["stop"], "/voice/stop", undefined],
])("%p reaches the gateway and prints its answer", async (argv, path, body) => {
    expect(await run(argv)).toEqual({ code: 0, out: "ok\n", sent: [[`http://gw${path}`, body === undefined ? undefined : JSON.stringify(body)]] });
});

test("a usage error, words from an empty stdin included, is told on stdout with exit 2 and reaches no gateway", async () => {
    for (const argv of [["join"], ["dance"], ["say", "  "], ["say", "-"]]) {
        const ran = await run(argv, { stdin: async () => "\n" });
        expect(ran).toMatchObject({ code: 2, sent: [] });
        expect(ran.out).toContain("usage: discord-voice");
    }
});

test("a missing, unreachable or refusing gateway is exit 2 with the reason on stdout", async () => {
    expect(await run(["status"], { gatewayUrl: async () => undefined })).toMatchObject({ code: 2, out: expect.stringContaining("isn't running yet") });
    expect(await run(["leave"], { fetch: () => Promise.reject(new Error("ECONNREFUSED")) })).toMatchObject({ code: 2, out: expect.stringContaining("ECONNREFUSED") });
    expect(await run(["join", "1"], { fetch: async () => new Response("channelId required", { status: 400 }) })).toMatchObject({ code: 2, out: "discord-voice: channelId required\n" });
});
