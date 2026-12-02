import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { sandboxRequestFor } from "@intentic/sandbox-contract";
import { effectiveGuardrails } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import { type Guardrails, GuardrailsSchema, type GuardrailsView } from "@intentic/sandbox-contract/schemas/guardrails";

// The agent's `guardrails` command against the route the contract declares: it reads what the sandbox stops for and
// prints it, and it has no way to change any of it.

const BIN = join(packageRoot(import.meta.url), "bin", "guardrails");
const TOKEN = join(mkdtempSync(join(tmpdir(), "guardrails-cli-")), "agent.token");
writeFileSync(TOKEN, "agent-token-for-the-suite\n");

const viewOf = (document: Partial<Guardrails>, unreadable = false): GuardrailsView => {
    const guardrails = GuardrailsSchema.parse(document);
    return { guardrails, unreadable, effective: [...effectiveGuardrails(guardrails)] };
};

interface Daemon {
    readonly port: number;
    readonly seen: string[];
    view: GuardrailsView;
    readonly close: () => Promise<void>;
}

const daemon = async (): Promise<Daemon> => {
    const seen: string[] = [];
    const state = { view: viewOf({}) };
    const server: Server = createServer((request, response) => {
        // Only what a command sent: a port scanner's probe carries no agent token.
        if (request.headers["x-intentic-agent"] === undefined) {
            response.writeHead(404);
            response.end();
            return;
        }
        seen.push(`${request.method} ${request.url}`);
        const declared = sandboxRequestFor(["guardrails", "get"], undefined);
        const found = request.method === declared?.method && request.url === declared?.path;
        response.writeHead(found ? 200 : 404, { "content-type": "application/json" });
        response.end(JSON.stringify(found ? state.view : { message: `nothing at ${request.url}` }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // SAFETY: a server listening on a TCP host and port answers its address as an AddressInfo, never a pipe's string.
    const { port } = server.address() as AddressInfo;
    return {
        port,
        seen,
        get view() {
            return state.view;
        },
        set view(next) {
            state.view = next;
        },
        close: () => new Promise((resolve) => server.close(() => resolve())),
    };
};

const run = (port: number, args: readonly string[]): Promise<{ code: number | null; stdout: string }> =>
    new Promise((resolve) => {
        const child = spawn(process.execPath.endsWith("bun") ? "node" : process.execPath, [BIN, ...args], {
            env: { ...process.env, SANDBOX_PORT: String(port), INTENTIC_AGENT_TOKEN_PATH: TOKEN, INTENTIC_TURN_OWNER: "conv-cli" },
        });
        let stdout = "";
        child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString();
        });
        child.on("close", (code) => resolve({ code, stdout }));
    });

describe("the guardrails command", () => {
    let server: Daemon;
    beforeAll(async () => {
        server = await daemon();
    });
    afterAll(async () => {
        await server.close();
    });
    beforeEach(() => {
        server.seen.length = 0;
    });

    it("prints the posture, then every use case's answer and where it came from, then the owner's per-item answers", async () => {
        server.view = viewOf({
            posture: "comfort",
            useCases: { "agents.questions": "ask" },
            items: { "secrets.newHost:GITHUB_TOKEN": "ask", "outward.actions:slack.*": "queue" },
            paymentCapUsd: "25",
        });
        const { code, stdout } = await run(server.port, []);
        expect(code).toBe(0);
        expect(server.seen).toEqual(["GET /guardrails"]);
        const lines = stdout.split("\n");
        expect(lines[0]).toBe("Guardrails: Comfort: nothing waits for a person, except the few things only a person can do.");
        expect(lines.find((line) => line.trimStart().startsWith("sandbox.commands"))).toMatch(/^ {2}sandbox\.commands +allow +\(the posture\) — the safety judge/);
        expect(lines.find((line) => line.trimStart().startsWith("agents.questions"))).toMatch(/ask +\(the owner's answer for this use case\)/);
        expect(lines.find((line) => line.trimStart().startsWith("outside.risky"))).toMatch(/queue +\(the posture\)/);
        expect(lines.find((line) => line.trimStart().startsWith("payments"))).toContain("allow  (the posture, up to $25 (above it, queued))");
        // Every use case the daemon named, each on its own line.
        for (const { useCase } of server.view.effective) {
            expect(lines.filter((line) => line.startsWith(`  ${useCase} `))).toHaveLength(1);
        }
        expect(stdout).toContain("The owner's answers for single items, which win over their use case:\n  outward.actions:slack.*       queue\n  secrets.newHost:GITHUB_TOKEN  ask\n");
        expect(stdout).toContain("Only the owner changes these, on Sandbox ▸ Guardrails.");
    });

    it("says when the owner's document could not be read, and that everything answers as Secure", async () => {
        server.view = viewOf({ posture: "secure" }, true);
        const { code, stdout } = await run(server.port, []);
        expect(code).toBe(0);
        expect(stdout).toContain("Guardrails: Secure: what a gate would ask about waits for the owner on a card.\nThe owner's guardrails could not be read");
        expect(stdout).toContain("No answers for single items");
    });

    it("hands the daemon's answer on whole with --json", async () => {
        server.view = viewOf({ posture: "secure" });
        const { code, stdout } = await run(server.port, ["--json"]);
        expect(code).toBe(0);
        expect(JSON.parse(stdout)).toEqual(server.view);
    });

    it("explains every answer with --help, without asking the daemon", async () => {
        const { code, stdout } = await run(server.port, ["--help"]);
        expect(code).toBe(0);
        expect(stdout).toContain("guardrails — what this sandbox stops for, and why (read-only)");
        expect(stdout).toContain("queue: it does not run now and your turn does not wait");
        expect(stdout).toContain("never route around it");
        expect(server.seen).toEqual([]);
    });

    it("has nothing that writes: any other word is refused before the daemon is asked", async () => {
        for (const args of [["set", "posture", "comfort"], ["posture", "comfort"], ["--set", "agents.questions=allow"]]) {
            const { code, stdout } = await run(server.port, args);
            expect(code).toBe(2);
            expect(stdout).toContain("guardrails: only the owner changes the guardrails, on Sandbox ▸ Guardrails; this command only reads them.");
        }
        expect(server.seen).toEqual([]);
    });
});
