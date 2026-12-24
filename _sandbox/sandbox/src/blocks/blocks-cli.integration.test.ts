import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { sandboxRequestFor } from "@intentic/sandbox-contract";
import { BlockAddSchema, BlockCheckedSchema, BlockCheckSchema, BlockLiftedSchema, BlockSchema, BlocksListSchema, InputsListSchema } from "@intentic/sandbox-contract/schemas/blocks";

// The agent's `blocks` command against the routes the contract declares: each request is one the contract takes, and each
// answer the contract shapes prints and exits as promised.

const BIN = join(packageRoot(import.meta.url), "bin", "blocks");
const TOKEN = join(mkdtempSync(join(tmpdir(), "blocks-cli-")), "agent.token");
writeFileSync(TOKEN, "agent-token-for-the-suite\n");

const MALLORY = { name: "github.account", value: "66", what: "GitHub account", shown: "mallory", size: "one" } as const;
const BLOCK = BlockSchema.parse({ id: "b1", all: [MALLORY], kind: "spam", why: "Only links.", by: { kind: "agent", conversationId: "for-9" }, at: Date.UTC(2026, 11, 24, 9), endsAt: Date.UTC(2027, 0, 23, 9) });

const seen: { readonly request: string; readonly body: unknown }[] = [];
let blocked: { readonly input: number; readonly block: string; readonly kind: "spam" }[] = [];

const declared = (procedure: string, input?: unknown): string => {
    const route = sandboxRequestFor(["blocks", procedure], input);
    return `${route?.method} ${route?.path}`;
};

const answerTo = (request: string, body: unknown): unknown => {
    switch (request) {
        case declared("list"):
            return BlocksListSchema.parse({ blocks: [{ ...BLOCK, stopped: 3 }] });
        case declared("add"):
            return BlockSchema.parse({ ...BLOCK, kind: BlockAddSchema.parse(body).kind });
        case declared("lift", { id: "b1" }):
            return BlockLiftedSchema.parse({ block: BLOCK, handedOver: 2 });
        case declared("check"):
            BlockCheckSchema.parse(body);
            return BlockCheckedSchema.parse({ blocked });
        default:
            return request.startsWith("GET /blocks/inputs?")
                ? InputsListSchema.parse({ inputs: [{ id: "i1", at: BLOCK.at, source: "forge", title: "Buy links", url: "https://github.com/acme/web/pull/9", parameters: [MALLORY], stoppedBy: "b1" }] })
                : undefined;
    }
};

let server: Server;
let port = 0;
beforeAll(async () => {
    server = createServer((request, response) => {
        let raw = "";
        request.on("data", (chunk: Buffer) => (raw += chunk.toString()));
        request.on("end", () => {
            // Only what a command sent: a port scanner's probe carries no agent token.
            const asked = `${request.method} ${request.url}`;
            const body = raw === "" ? undefined : JSON.parse(raw);
            const answer = request.headers["x-intentic-agent"] === undefined ? undefined : answerTo(asked, body);
            if (request.headers["x-intentic-agent"] !== undefined) {
                seen.push({ request: asked, body });
            }
            response.writeHead(answer === undefined ? 404 : 200, { "content-type": "application/json" });
            response.end(JSON.stringify(answer ?? { message: `nothing at ${asked}` }));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // SAFETY: a server listening on a TCP host and port answers its address as an AddressInfo, never a pipe's string.
    port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
    seen.length = 0;
    blocked = [];
});

const run = (...args: string[]): Promise<{ readonly code: number | null; readonly stdout: string }> =>
    new Promise((resolve) => {
        const child = spawn("node", [BIN, ...args], { env: { ...process.env, SANDBOX_PORT: String(port), INTENTIC_AGENT_TOKEN_PATH: TOKEN, INTENTIC_TURN_OWNER: "for-9" } });
        let stdout = "";
        child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
        child.on("close", (code) => resolve({ code, stdout }));
    });

test("`blocks` prints who is blocked, why, by whom and until when", async () => {
    const { code, stdout } = await run();
    expect(code).toBe(0);
    expect(stdout).toBe(`b1  spam      GitHub account mallory, until 2027-01-23 09:00 UTC\n         Only links. (agent for-9, 2026-12-24 09:00; stopped 3)\n`);
});

test("`blocks input` asks for this conversation's own and prints each value as a flag takes it", async () => {
    const { code, stdout } = await run("input");
    expect(code).toBe(0);
    expect(seen[0]?.request).toBe("GET /blocks/inputs?conversationId=for-9");
    expect(stdout).toContain("github.account=66  (GitHub account mallory)");
    expect(stdout).toContain("[stopped by b1]");
    await run("input", "--all", "--limit", "5");
    expect(seen[1]?.request).toBe("GET /blocks/inputs?limit=5");
});

test("`blocks add` sends a block the contract takes, and refuses one with no kind, no reason or no value before asking", async () => {
    const { code, stdout } = await run("add", "github.account=66", "github.repository=acme/web", "--harmful", "--why", "Steers agents.");
    expect({ code, body: seen[0]?.body }).toEqual({
        code: 0,
        body: { all: [{ name: "github.account", value: "66" }, { name: "github.repository", value: "acme/web" }], kind: "harmful", why: "Steers agents." },
    });
    expect(stdout).toContain("`blocks lift b1` takes it back.");
    seen.length = 0;
    for (const args of [["github.account=66", "--why", "x"], ["github.account=66", "--spam"], ["--spam", "--why", "x"], ["mallory", "--spam", "--why", "x"]]) {
        const refused = await run("add", ...args);
        expect(refused.code).not.toBe(0);
        expect(refused.stdout).toMatch(/^blocks: /);
    }
    expect(seen).toEqual([]);
});

test("`blocks lift --hand-over` hands over what it stopped; `blocks check` answers a script by its exit code", async () => {
    expect((await run("lift", "b1", "--hand-over")).stdout).toBe("b1 is lifted. 2 of the messages it stopped were handed over.\n");
    expect(seen[0]?.body).toEqual({ handOver: true });
    expect(await run("check", "github.account=1")).toMatchObject({ code: 0, stdout: "No block would stop it.\n" });
    blocked = [{ input: 0, block: "b1", kind: "spam" }];
    expect(await run("check", "github.account=66")).toMatchObject({ code: 1, stdout: "b1 would stop it (spam).\n" });
});

test("a refusal is said in the daemon's words, with a failing exit", async () => {
    const { code, stdout } = await run("lift", "gone");
    expect(code).not.toBe(0);
    expect(stdout).toContain("nothing at POST /blocks/gone/lift");
});
