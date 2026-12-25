import { createDaemonApi } from "@intentic/extension-api/runtime";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { createDaemonClient, type DaemonDoor } from "./daemon.js";
import type { Logger } from "./log.js";

const recordingLog = (): { log: Logger; warned: Array<{ fields: object; msg: string }> } => {
    const warned: Array<{ fields: object; msg: string }> = [];
    const keep = (fields: object, msg: string): void => {
        warned.push({ fields, msg });
    };
    return { log: { info: () => undefined, warn: keep, error: keep }, warned };
};

// A client whose daemon answers what it is told to, in order, with every request it was asked kept.
const answering = (...answers: (Response | Error)[]) => {
    const asked: Array<{ path: string; body: unknown }> = [];
    const door: DaemonDoor = {
        request: async (path: string, init?: RequestInit) => {
            asked.push({ path, body: init?.body });
            const answer = answers.shift() ?? new Response("unexpected", { status: 500 });
            if (answer instanceof Error) {
                throw answer;
            }
            return answer;
        },
    };
    const { log, warned } = recordingLog();
    return { client: createDaemonClient("discord", door, log), asked, warned };
};

const streaming = (...chunks: Uint8Array[]): ReadableStream<Uint8Array> =>
    new ReadableStream({
        start(controller) {
            for (const chunk of chunks) {
                controller.enqueue(chunk);
            }
            controller.close();
        },
    });

// A report the daemon did not take must reach the gateway's log: nothing else ever sees it.
test("a report the daemon refuses or that cannot reach it is logged, and still resolves", async () => {
    const refused = new TypeError("fetch failed");
    const { client, warned } = answering(new Response("no such provider", { status: 404 }), refused);
    await client.failure("the bot token was revoked");
    await client.status({ connections: [] });
    expect(warned).toEqual([
        { fields: { detail: "the bot token was revoked", status: 404 }, msg: "/listeners/discord/failure returned 404" },
        { fields: { err: refused }, msg: "/listeners/discord/status failed" },
    ]);
});

// The listener routes answer only the extension's own token, so every call carries it in the extension grant's header
// and nothing in the panel token's.
test("every call rides the extension token header", async () => {
    const seen: Headers[] = [];
    stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
        seen.push(new Headers(init?.headers));
        return new Response(JSON.stringify({ automations: [], connectors: [] }), { status: 200 });
    });
    try {
        // The door a gateway is actually handed: the process api's, which presents the extension's token on every request.
        const api = createDaemonApi({ url: "http://127.0.0.1:1", token: "ext-token", id: "intentic.discord", permissions: [] });
        const client = createDaemonClient("discord", api, recordingLog().log);
        await client.state();
        await client.status({ connections: [] });
    } finally {
        unstubAllGlobals();
    }
    expect(seen.map((headers) => headers.get("x-intentic-extension"))).toEqual(["ext-token", "ext-token"]);
    expect(seen.filter((headers) => headers.has("x-intentic-panel"))).toEqual([]);
});

// One bad line in a streamed reply used to throw out of JSON.parse and end the dispatch, losing every frame after it.
test("a streamed dispatch skips and logs a line that is not JSON, and delivers the frames around it", async () => {
    const bytes = new TextEncoder().encode(`{"automationId":"a1","delta":"héllo"}\nnot json\n\n{"automationId":"a1","end":true}`);
    // The "é" is split across two chunks, as a network may deliver it.
    const at = bytes.indexOf(0xc3) + 1;
    const { client, warned } = answering(new Response(streaming(bytes.subarray(0, at), bytes.subarray(at))));
    const received: unknown[] = [];
    const message = { provider: "discord", type: "message", id: "m1", channelId: "c1", author: { id: "u1", name: "U" }, content: "hi", timestamp: "0" };
    await client.dispatchStreaming(message, (frame) => received.push(frame));
    expect(received).toEqual([
        { automationId: "a1", delta: "héllo" },
        { automationId: "a1", end: true },
    ]);
    expect(warned.map((entry) => entry.fields)).toEqual([{ line: "not json" }]);
});

// Discord's calls speak through this: the PCM comes back as it is made, at the rate the daemon names once for the whole
// answer; 204 is nothing to say, and a refusal carries the daemon's words.
test("speak streams back the daemon's PCM at the rate it names, and tells nothing to say from a refusal", async () => {
    const { client, asked } = answering(
        new Response(streaming(new Uint8Array([1, 0, 2]), new Uint8Array([0])), { headers: { "x-sample-rate": "24000" } }),
        new Response(null, { status: 204 }),
        new Response("no speech runtime", { status: 501 }),
        new Response(streaming()),
    );
    const speech = await client.speak("Dzień dobry.", { lang: "pl" });
    expect(speech?.sampleRate).toBe(24_000);
    expect(await Array.fromAsync(speech?.pcm ?? [], (chunk) => [...chunk])).toEqual([[1, 0, 2], [0]]);
    expect(asked).toEqual([{ path: "/speech/say?as=plain&lang=pl", body: "Dzień dobry." }]);
    expect(await client.speak("```ts```")).toBeUndefined();
    await expect(client.speak("hello")).rejects.toThrow("/speech/say returned 501: no speech runtime");
    await expect(client.speak("hello")).rejects.toThrow("without a sample rate");
});

// Stop is a person's press relayed: a refusal of the route itself is an error carrying what the daemon said, never a
// silent "not stopped".
test("stop hands back the daemon's answer, and a refused route is an error in the daemon's words", async () => {
    const answer = { stopped: false, reason: "Only someone the assistant answers can stop it." };
    const { client, asked } = answering(Response.json(answer), new Response("invalid stop body", { status: 400 }));
    const stop = { conversationId: "conv-1", author: { id: "u1", name: "mark", groups: ["g1"] } };
    expect(await client.stop(stop)).toEqual(answer);
    expect(asked).toEqual([{ path: "/listeners/discord/stop", body: JSON.stringify(stop) }]);
    await expect(client.stop(stop)).rejects.toThrow("/listeners/discord/stop returned 400: invalid stop body");
});
