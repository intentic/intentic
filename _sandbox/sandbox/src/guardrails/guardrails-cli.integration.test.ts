import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { sandboxRequestFor } from "@intentic/sandbox-contract";
import { effectiveGuardrails } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import { GuardrailsSchema, type GuardrailsView } from "@intentic/sandbox-contract/schemas/guardrails";

// The agent's `guardrails` command against the route the contract declares: it reads what the sandbox stops for and
// prints it, and it has no way to change any of it.

const BIN = join(packageRoot(import.meta.url), "bin", "guardrails");
const TOKEN = join(mkdtempSync(join(tmpdir(), "guardrails-cli-")), "agent.token");
writeFileSync(TOKEN, "agent-token-for-the-suite\n");

const guardrails = GuardrailsSchema.parse({ posture: "comfort", useCases: { "agents.questions": "ask" }, items: { "outward.actions:slack.*": "queue" }, paymentCapUsd: "25" });
let view: GuardrailsView = { guardrails, unreadable: false, effective: [...effectiveGuardrails(guardrails)] };
const seen: string[] = [];
let server: Server;

beforeAll(async () => {
    server = createServer((request, response) => {
        // Only what a command sent: a port scanner's probe carries no agent token.
        const asked = request.headers["x-intentic-agent"] === undefined ? undefined : `${request.method} ${request.url}`;
        if (asked !== undefined) {
            seen.push(asked);
        }
        const declared = sandboxRequestFor(["guardrails", "get"], undefined);
        response.writeHead(asked === `${declared?.method} ${declared?.path}` ? 200 : 404, { "content-type": "application/json" });
        response.end(JSON.stringify(view));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
    seen.length = 0;
});

const run = (...args: string[]): Promise<{ code: number | null; stdout: string }> =>
    new Promise((resolve) => {
        // SAFETY: a server listening on a TCP host and port answers its address as an AddressInfo, never a pipe's string.
        const { port } = server.address() as AddressInfo;
        const child = spawn("node", [BIN, ...args], { env: { ...process.env, SANDBOX_PORT: String(port), INTENTIC_AGENT_TOKEN_PATH: TOKEN, INTENTIC_TURN_OWNER: "conv-cli" } });
        let stdout = "";
        child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
        child.on("close", (code) => resolve({ code, stdout }));
    });

test("prints every use case's answer and where it came from, then the owner's per-item answers, or all of it as JSON", async () => {
    const { code, stdout } = await run();
    expect(code).toBe(0);
    expect(seen).toEqual(["GET /guardrails"]);
    const lines = stdout.split("\n");
    for (const { useCase, rule } of view.effective) {
        expect(lines.filter((line) => line.startsWith(`  ${useCase} `))).toEqual([expect.stringContaining(` ${rule} `)]);
    }
    expect(stdout).toMatch(/agents\.questions +ask +\(the owner's answer for this use case\)/);
    expect(stdout).toMatch(/payments +allow +\(the posture, up to \$25 \(above it, queued\)\)/);
    expect(stdout).toMatch(/outward\.actions:slack\.\* +queue\n/);
    expect(JSON.parse((await run("--json")).stdout)).toEqual(view);
    view = { ...view, unreadable: true };
    expect((await run()).stdout).toContain("The owner's guardrails could not be read");
});

test("has nothing that writes: any other word is refused before the daemon is asked", async () => {
    for (const args of [["set", "posture", "comfort"], ["--set", "agents.questions=allow"]]) {
        expect(await run(...args)).toEqual({ code: 2, stdout: expect.stringContaining("only the owner changes the guardrails") });
    }
    expect(seen).toEqual([]);
});
