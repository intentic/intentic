import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { sandboxRequestFor } from "@intentic/sandbox-contract";
import { BackupNowSchema, type BackupStatus, BackupStatusSchema, type RepoBackup } from "@intentic/sandbox-contract/schemas/git/backup";
import { tempDir } from "./git.testing.js";

// The agent's `backup` command against the routes the contract declares: `now` presses "back up now" and, with --wait,
// follows it to a verdict its exit code carries.

const BIN = join(packageRoot(import.meta.url), "bin", "backup");

const statusOf = (repos: readonly Partial<RepoBackup>[]): BackupStatus =>
    BackupStatusSchema.parse({ automatic: true, repos: repos.map((repo) => ({ repo: "root", state: "backed-up", ahead: 0, behind: 0, destination: "branch", ...repo })) });

// What the daemon answers: each status read in turn (the last one stands), and the press.
let reads: BackupStatus[] = [];
let pressed = statusOf([]);
let refusal: string | undefined;
let seen: string[] = [];
let server: Server;
let env: Record<string, string>;

beforeAll(async () => {
    const status = sandboxRequestFor(["git", "backup"], undefined);
    const press = sandboxRequestFor(["git", "backupNow"], {});
    server = createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) {
            chunks.push(chunk as Buffer);
        }
        const body = Buffer.concat(chunks).toString("utf8");
        seen.push(`${request.method} ${request.url}${body}`);
        const answer = (code: number, value: unknown) => response.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(value));
        if (refusal !== undefined) {
            answer(403, { error: refusal });
        } else if (request.method === status?.method && request.url === status?.path) {
            answer(200, reads.length > 1 ? reads.shift() : reads[0]);
        } else if (request.method === press?.method && request.url === press?.path) {
            BackupNowSchema.parse(JSON.parse(body));
            answer(200, pressed);
        } else {
            answer(404, {});
        }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const token = join(await tempDir(), "agent.token");
    await writeFile(token, "agent-token-for-the-suite\n");
    // SAFETY: a server listening on a TCP host and port answers its address as an AddressInfo, never a pipe's string.
    const { port } = server.address() as AddressInfo;
    env = { SANDBOX_PORT: String(port), INTENTIC_AGENT_TOKEN_PATH: token, INTENTIC_TURN_OWNER: "conv-cli", INTENTIC_BACKUP_POLL_MS: "20", INTENTIC_BACKUP_WAIT_MS: "60000" };
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
    seen = [];
    refusal = undefined;
});

const run = (args: readonly string[], over: Record<string, string> = {}): Promise<{ code: number | null; stdout: string; verdict: string | undefined }> =>
    new Promise((resolve) => {
        const child = spawn("node", [BIN, ...args], { env: { ...process.env, ...env, ...over } });
        let stdout = "";
        child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
        child.on("close", (code) => resolve({ code, stdout, verdict: stdout.trimEnd().split("\n").at(-1) }));
    });

const AT = Date.now();
const secret: Partial<RepoBackup> = {
    repo: "docs",
    state: "problem",
    branch: "main",
    upstream: "origin/main",
    ahead: 1,
    problem: { kind: "secret", reason: "held here", findings: [{ path: "src/config.ts", line: 12, rule: "GitHub token", commit: "abc1234" }], since: AT, at: AT },
};

test("status names what keeps each repository off its remote, and --json hands the daemon's answer on whole", async () => {
    reads = [statusOf([{ branch: "main", upstream: "origin/main" }, secret, { repo: "scratch", state: "no-remote" }])];
    const plain = await run([]);
    expect(plain.code).toBe(0);
    expect(plain.stdout).toContain("src/config.ts:12");
    expect(JSON.parse((await run(["status", "--json"])).stdout)).toEqual(reads[0]);
});

test("now --wait follows the push until nothing is going", async () => {
    pressed = statusOf([{ state: "waiting", ahead: 2 }]);
    reads = [statusOf([{ state: "sending", ahead: 2 }]), statusOf([{ lastBackedUpAt: AT }])];
    expect(await run(["now", "--wait"])).toMatchObject({ code: 0, verdict: "Everything is backed up." });
    expect(seen).toEqual(["POST /git/backup{}", "GET /git/backup", "GET /git/backup"]);
});

test("now --wait exits 1 on a problem and 3 on a deadline, and answers only for the repository named", async () => {
    pressed = statusOf([{ state: "sending", ahead: 1 }, { repo: "docs", state: "sending", ahead: 1 }]);
    reads = [statusOf([{ state: "sending", ahead: 1 }, secret])];
    expect(await run(["now", "--repo", "docs", "--wait"])).toMatchObject({ code: 1, verdict: "Not backed up: docs (secret)." });
    expect(seen[0]).toBe('POST /git/backup{"repo":"docs"}');
    expect((await run(["now", "--repo", "root", "--wait"], { INTENTIC_BACKUP_WAIT_MS: "50" })).code).toBe(3);
});

test("what it does not take is refused before the daemon is asked, and the daemon's own refusal is handed on", async () => {
    for (const args of [["push"], ["status", "--wait"], ["now", "site"], ["now", "--repo"], ["now", "--force"]]) {
        expect([args, (await run(args)).code]).toEqual([args, 2]);
    }
    expect(seen).toEqual([]);
    refusal = "agent token not valid for this route";
    expect(await run(["status"])).toMatchObject({ code: 2, verdict: `backup: ${refusal}` });
});
