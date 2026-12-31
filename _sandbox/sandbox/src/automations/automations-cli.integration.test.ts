import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { type NeedAsk, NeedAskSchema } from "@intentic/sandbox-contract/schemas/needs";

// The agent's `automations propose` for a chat on a website: what it asks the daemon to save, and what it refuses before
// asking. The ask is read with the contract's own schema, so a field the daemon would not take fails here.

const BIN = join(packageRoot(import.meta.url), "bin", "automations");
const TOKEN = join(mkdtempSync(join(tmpdir(), "automations-cli-")), "agent.token");
writeFileSync(TOKEN, "agent-token-for-the-suite\n");

const asked: string[] = [];
let server: Server;

beforeAll(async () => {
    server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
            // Only what a command sent: a port scanner's probe carries no agent token.
            if (request.headers["x-intentic-agent"] !== undefined && request.url === "/needs/ask") {
                asked.push(Buffer.concat(chunks).toString());
            }
            response.writeHead(200, { "content-type": "application/json" }).end('{"state":"met","message":"Saved."}');
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
    asked.length = 0;
});

const propose = (...args: string[]): Promise<{ code: number | null; out: string }> =>
    new Promise((resolve) => {
        // SAFETY: a server listening on a TCP host and port answers its address as an AddressInfo, never a pipe's string.
        const { port } = server.address() as AddressInfo;
        const child = spawn("node", [BIN, "propose", "site-chat", "--prompt", "Answer them.", ...args], {
            env: { ...process.env, SANDBOX_PORT: String(port), INTENTIC_AGENT_TOKEN_PATH: TOKEN, INTENTIC_TURN_OWNER: "conv-cli" },
        });
        let out = "";
        child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => (out += chunk.toString()));
        child.on("close", (code) => resolve({ code, out }));
    });
const ask = (): NeedAsk => NeedAskSchema.parse(JSON.parse(asked[0] ?? "{}").ask);

test("a chat only a person answers names its sites as a browser does, and the read-only role and folders of its agent", async () => {
    const said = await propose("--on", "webchat", "--site", "https://Example.com/shop", "--site", "https://www.example.com", "--answered-by", "person", "--visitors-read", "docs/guide/");
    expect(said).toEqual({ code: 0, out: "Saved.\n" });
    expect(ask()).toMatchObject({
        automation: {
            trigger: { kind: "listener", provider: "webchat", allowedOrigins: ["https://example.com", "https://www.example.com"] },
            webchat: { answeredBy: "person" },
            actsAs: "visitor-chat",
        },
        visitorFolders: ["docs/guide/"],
    });
});

test("a person first, then the agent, with the panel's own words and a bot check", async () => {
    await propose("--on", "webchat", "--site", "https://example.com", "--answered-by", "person", "--agent-after", "2m", "--title", "Ask us", "--bot-check", "--position", "bottom-right");
    expect(ask()).toMatchObject({ automation: { webchat: { answeredBy: "person", agentAfterSeconds: 120, title: "Ask us", antiBot: "pow", position: "bottom-right" } } });
});

test.each([
    ["no site", ["--on", "webchat"], "needs each site"],
    ["a site that is no address", ["--on", "webchat", "--site", "example.com"], "takes a site's address"],
    ["a wait with nobody to wait for", ["--on", "webchat", "--site", "https://example.com", "--agent-after", "1m"], "give --answered-by person"],
    ["a chat's option on another listener", ["--on", "slack", "--site", "https://example.com"], "give --on webchat"],
])("%s is refused before anyone is asked", async (_what, args, why) => {
    const { code, out } = await propose(...args);
    expect([code === 0, out, asked]).toEqual([false, expect.stringContaining(why), []]);
});
