import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { ManageActionsSchema } from "@intentic/sandbox-contract/schemas/manage";
import { presses } from "./manage-gate.js";

// The agent's `manage` command against the actions the contract declares: the list, the words and where each input goes
// come from the daemon's answer, and what it says back becomes the exit code a turn acts on.

const BIN = join(packageRoot(import.meta.url), "bin", "manage");
const TOKEN = join(mkdtempSync(join(tmpdir(), "manage-cli-")), "agent.token");
writeFileSync(TOKEN, "agent-token-for-the-suite\n");

const actions = ManageActionsSchema.parse({
    actions: [...presses().values()].map(({ name, summary, description, press, method, path, inputs }) => ({ name, summary, description, press, rule: press === "card" ? "ask" : "allow", method, path, inputs: [...inputs] })),
});

interface Call {
    readonly line: string;
    readonly body: string;
    readonly headers: IncomingHttpHeaders;
}
let answer: { status: number; type?: string; body: string } = { status: 200, body: '{"ok":true}' };
const calls: Call[] = [];
let server: Server;

beforeAll(async () => {
    server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
            // Only what a command sent: a port scanner's probe carries no agent token.
            if (request.headers["x-intentic-agent"] === undefined) {
                response.writeHead(404).end();
                return;
            }
            if (request.url === "/manage/actions") {
                response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(actions));
                return;
            }
            calls.push({ line: `${request.method} ${request.url}`, body: Buffer.concat(chunks).toString(), headers: request.headers });
            response.writeHead(answer.status, { "content-type": answer.type ?? "application/json" }).end(answer.body);
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
    calls.length = 0;
    answer = { status: 200, body: '{"ok":true}' };
});

const run = (...args: string[]): Promise<{ code: number | null; out: string }> =>
    new Promise((resolve) => {
        // SAFETY: a server listening on a TCP host and port answers its address as an AddressInfo, never a pipe's string.
        const { port } = server.address() as AddressInfo;
        const child = spawn("node", [BIN, ...args], { env: { ...process.env, SANDBOX_PORT: String(port), INTENTIC_AGENT_TOKEN_PATH: TOKEN, INTENTIC_TURN_OWNER: "conv-cli" } });
        let out = "";
        child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => (out += chunk.toString()));
        child.on("close", (code) => resolve({ code, out }));
    });

test("lists every action with what it answers now, narrows by a word, and says what one takes", async () => {
    const { code, out } = await run();
    expect(code).toBe(0);
    for (const { name, rule } of actions.actions) {
        expect(out.split("\n").filter((line) => line.startsWith(`${name} `))).toEqual([expect.stringContaining(` ${rule} `)]);
    }
    expect((await run("list", "runner")).out).not.toContain("agents.land ");
    const shown = await run("show", "addRunner");
    expect(shown.out).toMatch(/^ {2}host: string/m);
    expect(shown.out).toMatch(/^ {2}name: string/m);
    expect(calls).toEqual([]);
});

test("sends each input where its route reads it, with the case beside it and never in the body", async () => {
    const { code, out } = await run("land", "id=conv 1", "--why", "tests pass – ready");
    expect([code, out]).toEqual([0, expect.stringMatching(/^Done: /)]);
    expect(calls[0]).toMatchObject({ line: "POST /agents/conv%201/land", body: "" });
    expect(decodeURIComponent(String(calls[0]?.headers["x-intentic-manage-why"]))).toBe("tests pass – ready");
    await run("pairRunner", "id=build");
    await run("automations.setEnabled", "id=nightly", "enabled=false");
    await run("guardrails.setItems", "--json", '{"items":[{"useCase":"devices.commands","item":"rog","rule":"allow"}]}');
    expect(calls.slice(1).map(({ line, body }) => [line, body])).toEqual([
        ["POST /system/runners/pair?id=build", ""],
        ["POST /automations/nightly/enabled", '{"enabled":false}'],
        ["PUT /guardrails/items/several", '{"items":[{"useCase":"devices.commands","item":"rog","rule":"allow"}]}'],
    ]);
});

test("names the turn's own conversation as self, and prints an action that answers in a sentence as that sentence", async () => {
    answer = { status: 200, body: JSON.stringify({ ok: true, message: "Booked. When this turn ends, it moves." }) };
    expect(await run("moveHere", "id=self", "--why", "it drives marta")).toEqual({ code: 0, out: "Booked. When this turn ends, it moves.\n" });
    expect(calls[0]?.line).toBe("POST /agents/conv-cli/move-here");
    // Only a conversation is ever "self": any other action's id is what it says.
    await run("automations.setEnabled", "id=self", "enabled=false");
    expect(calls[1]?.line).toBe("POST /automations/self/enabled");
});

test("prints a streamed action line by line, and fails when it did", async () => {
    const frames = (...sent: object[]) => sent.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("");
    answer = { status: 200, type: "text/event-stream", body: frames({ kind: "line", text: "pulling" }, { kind: "result", message: "Runner build is up." }) };
    expect(await run("addRunner", "host=omen", "name=build")).toEqual({ code: 0, out: "pulling\nRunner build is up.\n" });
    answer = { ...answer, body: frames({ kind: "line", text: "pulling" }, { kind: "error", message: "no space left" }) };
    expect(await run("addRunner", "host=omen", "name=build")).toEqual({ code: 1, out: "pulling\nno space left\n" });
});

test("exits 3 while a person has it, 1 when refused, and 2 for a call it cannot read", async () => {
    answer = { status: 409, body: JSON.stringify({ error: { type: "queued_for_owner", message: "It has not been done yet." } }) };
    expect(await run("addRunner", "host=omen", "name=build")).toMatchObject({ code: 3, out: expect.stringContaining("It has not been done yet.") });
    answer = { status: 403, body: JSON.stringify({ error: { type: "declined", message: "The owner said no." } }) };
    expect(await run("land", "id=c1")).toMatchObject({ code: 1, out: expect.stringContaining("The owner said no.") });
    calls.length = 0;
    expect((await run("land")).code).toBe(2);
    expect((await run("land", "conversation=c1")).code).toBe(2);
    expect((await run("nothing-like-it")).code).toBe(2);
    expect(calls).toEqual([]);
});
