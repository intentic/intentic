import { type CliIo, runAgentCli } from "./cli.js";
import { extensionOf, outboundOf } from "./media.js";

// What an agent sees from `whatsapp-agent …`: stdout only (it drops stderr), an exit code that never reads a failure as
// an answer, and a relative path read from where the agent stands rather than where the gateway runs.

const harness = (gateway: string | undefined, answer?: () => Promise<Response>) => {
    const out: string[] = [];
    const requests: { url: string; body: RequestInit["body"] }[] = [];
    const io: CliIo = {
        gatewayUrl: async () => gateway,
        fetch: async (url, init) => {
            requests.push({ url, body: init.body });
            return answer === undefined ? new Response("Sent.") : answer();
        },
        write: (text) => void out.push(text),
        cwd: "/workspace/reports",
    };
    return { io, out, requests };
};

test("a command becomes its gateway request, and the gateway's answer is the output", async () => {
    const h = harness("http://127.0.0.1:9");
    expect(await runAgentCli(["send", "the", "build", "passed"], h.io)).toBe(0);
    expect(await runAgentCli(["send-file", "q3.pdf", "the", "numbers"], h.io)).toBe(0);
    expect(h.requests).toEqual([
        { url: "http://127.0.0.1:9/send", body: JSON.stringify({ text: "the build passed" }) },
        { url: "http://127.0.0.1:9/send-file", body: JSON.stringify({ path: "/workspace/reports/q3.pdf", caption: "the numbers" }) },
    ]);
    expect(h.out).toEqual(["Sent.\n", "Sent.\n"]);
});

test("a usage error, a gateway that is down, and a refusal are all exit 2 with the reason on stdout", async () => {
    const usage = harness("http://127.0.0.1:9");
    expect(await runAgentCli(["send"], usage.io)).toBe(2);
    expect(usage.out.join("")).toContain("usage: whatsapp-agent <command>");
    expect(usage.requests).toEqual([]);

    const missing = harness(undefined);
    expect(await runAgentCli(["status"], missing.io)).toBe(2);
    expect(missing.out.join("")).toContain("isn't running yet");

    const refused = harness("http://127.0.0.1:9", async () => new Response("This WhatsApp agent has not heard from its owner yet", { status: 409 }));
    expect(await runAgentCli(["send", "hi"], refused.io)).toBe(2);
    expect(refused.out).toEqual(["whatsapp-agent: This WhatsApp agent has not heard from its owner yet\n"]);
});

test("a file goes as what its extension makes it, and a download is saved under its type's extension", () => {
    expect(outboundOf("chart.PNG")).toEqual({ mimeType: "image/png", kind: "image" });
    expect(outboundOf("clip.mp4")).toEqual({ mimeType: "video/mp4", kind: "video" });
    expect(outboundOf("memo.ogg")).toEqual({ mimeType: "audio/ogg", kind: "audio" });
    expect(outboundOf("data.csv")).toEqual({ mimeType: "application/octet-stream", kind: "document" });
    expect(extensionOf("image/jpeg")).toBe(".jpg");
    expect(extensionOf("audio/ogg; codecs=opus")).toBe(".ogg");
    expect(extensionOf(undefined)).toBe("");
});
