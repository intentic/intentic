import { type CliIo, runWhatsAppCli } from "./cli.js";

// What an agent sees from `whatsapp …`: stdout only (it drops stderr) and an exit code that never reads a failure as an
// answer.
const run = async (argv: readonly string[], over: Partial<CliIo> = {}) => {
    const out: string[] = [];
    const sent: [string, unknown][] = [];
    const code = await runWhatsAppCli(argv, {
        gatewayUrl: async () => "http://gw",
        fetch: async (url, init) => {
            sent.push([url, init.body]);
            return new Response("sent");
        },
        write: (text) => void out.push(text),
        ...over,
    });
    return { code, out: out.join(""), sent };
};

test("a command becomes its gateway request, and the gateway's answer is the output", async () => {
    const body = JSON.stringify({ chat: "+447700900123", text: "on my way" });
    expect(await run(["send", "+447700900123", "on", "my", "way"])).toEqual({ code: 0, out: "sent\n", sent: [["http://gw/send", body]] });
});

test("whatever is not an answer is exit 2 with the reason on stdout", async () => {
    for (const misused of [["send", "only-a-chat"], ["toString"]]) {
        expect(await run(misused)).toEqual({ code: 2, out: expect.stringContaining("usage: whatsapp <command>"), sent: [] });
    }
    expect(await run(["chats"], { gatewayUrl: async () => undefined })).toMatchObject({ code: 2, out: expect.stringContaining("isn't running yet") });
    expect(await run(["chats"], { fetch: () => Promise.reject(new Error("refused")) })).toMatchObject({ code: 2, out: expect.stringContaining("did not answer (refused)") });
    const unmatched = async () => new Response("No single WhatsApp chat matches Bob.", { status: 409 });
    expect(await run(["send", "Bob", "hi"], { fetch: unmatched })).toMatchObject({ code: 2, out: "whatsapp: No single WhatsApp chat matches Bob.\n" });
});
