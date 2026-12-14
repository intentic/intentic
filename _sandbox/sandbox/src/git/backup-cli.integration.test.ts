import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { sandboxRequestFor } from "@intentic/sandbox-contract";
import { BackupNowSchema, type BackupStatus, BackupStatusSchema, type RepoBackup } from "@intentic/sandbox-contract/schemas/git/backup";

// The agent's `backup` command against the routes the contract declares: it prints where each repository of the main
// tree stands in plain lines, and `now` presses "back up now" and, with --wait, follows it to a verdict.

const BIN = join(packageRoot(import.meta.url), "bin", "backup");
const TOKEN = join(mkdtempSync(join(tmpdir(), "backup-cli-")), "agent.token");
writeFileSync(TOKEN, "agent-token-for-the-suite\n");

const MINUTE = 60_000;

const statusOf = (repos: readonly Partial<RepoBackup>[], automatic = true): BackupStatus =>
    BackupStatusSchema.parse({ automatic, repos: repos.map((repo) => ({ repo: "root", state: "backed-up", ahead: 0, behind: 0, destination: "branch", ...repo })) });

interface Daemon {
    readonly port: number;
    // Every request a command sent, with its body when it had one.
    readonly seen: { readonly at: string; readonly body?: unknown }[];
    // What each GET answers, in turn; the last one stands once the list runs out.
    reads: BackupStatus[];
    // What the press answers.
    pressed: BackupStatus;
    // An answer in place of every one above, for a refusal.
    refusal: { readonly status: number; readonly body: unknown } | undefined;
    readonly close: () => Promise<void>;
}

const daemon = async (): Promise<Daemon> => {
    const state: Omit<Daemon, "port" | "close"> = { seen: [], reads: [statusOf([])], pressed: statusOf([]), refusal: undefined };
    const status = sandboxRequestFor(["git", "backup"], undefined);
    const press = sandboxRequestFor(["git", "backupNow"], {});
    const server: Server = createServer((request, response) => {
        // Only what a command sent: a port scanner's probe carries no agent token.
        if (request.headers["x-intentic-agent"] === undefined) {
            response.writeHead(404);
            response.end();
            return;
        }
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
            const at = `${request.method} ${request.url}`;
            const text = Buffer.concat(chunks).toString("utf8");
            state.seen.push(text === "" ? { at } : { at, body: JSON.parse(text) });
            const answer = (code: number, body: unknown) => {
                response.writeHead(code, { "content-type": "application/json" });
                response.end(JSON.stringify(body));
            };
            if (state.refusal !== undefined) {
                answer(state.refusal.status, state.refusal.body);
            } else if (request.method === status?.method && request.url === status?.path) {
                answer(200, state.reads.length > 1 ? state.reads.shift() : state.reads[0]);
            } else if (request.method === press?.method && request.url === press?.path) {
                BackupNowSchema.parse(JSON.parse(text));
                answer(200, state.pressed);
            } else {
                answer(404, { message: `nothing at ${at}` });
            }
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    // SAFETY: a server listening on a TCP host and port answers its address as an AddressInfo, never a pipe's string.
    const { port } = server.address() as AddressInfo;
    return Object.assign(state, { port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) });
};

const run = (port: number, args: readonly string[], env: Record<string, string> = {}): Promise<{ code: number | null; stdout: string }> =>
    new Promise((resolve) => {
        const child = spawn(process.execPath.endsWith("bun") ? "node" : process.execPath, [BIN, ...args], {
            env: { ...process.env, SANDBOX_PORT: String(port), INTENTIC_AGENT_TOKEN_PATH: TOKEN, INTENTIC_TURN_OWNER: "conv-cli", INTENTIC_BACKUP_POLL_MS: "20", ...env },
        });
        let stdout = "";
        child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString();
        });
        child.on("close", (code) => resolve({ code, stdout }));
    });

const AT = Date.now();

// One repository in each state a person meets, as the daemon would answer them.
const EVERY_STATE = statusOf([
    { repo: "root", branch: "main", remote: "origin", upstream: "origin/main", lastBackedUpAt: AT - 5 * MINUTE },
    { repo: "site", state: "waiting", branch: "main", upstream: "origin/main", ahead: 2 },
    {
        repo: "intentic",
        state: "problem",
        branch: "main",
        upstream: "origin/main",
        ahead: 1,
        behind: 3,
        problem: {
            kind: "auth",
            reason: "remote: Invalid username or token.",
            host: "github.com",
            since: AT - 30 * MINUTE,
            at: AT - 30 * MINUTE,
            fixing: { conversation: "fair-sage-ey2r", at: AT - 20 * MINUTE },
        },
    },
    {
        repo: "infra",
        state: "sending",
        branch: "main",
        upstream: "origin/main",
        ahead: 1,
        destination: "pull-request",
        pullRequest: { url: "https://github.com/acme/infra/pull/7", number: 7, branch: "intentic/backup", base: "main", opened: true },
    },
    {
        repo: "docs",
        state: "problem",
        branch: "main",
        upstream: "origin/main",
        ahead: 1,
        problem: {
            kind: "secret",
            reason: "held here: a GitHub token in what would be sent",
            findings: [{ path: ".env", rule: ".env file" }, { path: "src/config.ts", line: 12, rule: "GitHub token", commit: "abc1234" }],
            since: AT - 2 * MINUTE,
            at: AT - MINUTE,
            handedOver: true,
        },
    },
    { repo: "scratch", state: "no-remote", branch: "main" },
]);

describe("the backup command", () => {
    let server: Daemon;
    beforeAll(async () => {
        server = await daemon();
    });
    afterAll(async () => {
        await server.close();
    });
    beforeEach(() => {
        server.seen.length = 0;
        server.refusal = undefined;
    });

    it("prints each repository's state in plain lines: what is waiting, the problem in a person's terms, who is fixing it, the pull request", async () => {
        server.reads = [EVERY_STATE];
        for (const args of [[], ["status"]]) {
            const { code, stdout } = await run(server.port, args);
            expect(code).toBe(0);
            expect(stdout.split("\n")).toEqual([
                "This sandbox backs up by itself: saved versions go to the remote a moment after they are saved.",
                "",
                "root (main → origin/main): backed up, last sent 5 min ago",
                "",
                "site (main → origin/main): 2 versions waiting a moment to go",
                "",
                "intentic (main → origin/main): not backed up (auth): the remote did not accept the account, or none reached it: somebody has to connect or reconnect it",
                "    why: remote: Invalid username or token.",
                "    account to reconnect: github.com",
                "    being fixed by conversation fair-sage-ey2r (handed over 20 min ago): `agents show fair-sage-ey2r`",
                "    since 30 min ago",
                "    3 versions on the remote not here yet",
                "",
                "infra (main → a pull request into origin/main): sending 1 version now",
                "    pull request #7: https://github.com/acme/infra/pull/7 (intentic/backup into main)",
                "",
                "docs (main → origin/main): not backed up (secret): what would be sent looks like it holds a password, token or key, so it was held here and never sent",
                "    why: held here: a GitHub token in what would be sent",
                "    looks like a secret: .env (.env file)",
                "    looks like a secret: src/config.ts:12 (GitHub token, in abc1234)",
                "    already handed to an agent once: it waits for a person now",
                "    since 2 min ago, last met 1 min ago",
                "",
                "scratch (main): no remote to back up to: one has to be connected first",
                "",
            ]);
        }
        expect(server.seen.map(({ at }) => at)).toEqual(["GET /git/backup", "GET /git/backup"]);
    });

    it("says when the sandbox does not back up by itself, and when there is nothing to back up", async () => {
        server.reads = [statusOf([{ repo: "root", state: "manual", branch: "main", upstream: "origin/main", ahead: 3 }], false)];
        const manual = await run(server.port, ["status"]);
        expect(manual.stdout).toContain("This sandbox does not back up by itself: `backup now` sends what is saved.");
        expect(manual.stdout).toContain("root (main → origin/main): 3 versions waiting for `backup now`: this sandbox does not back up by itself");
        server.reads = [statusOf([])];
        expect((await run(server.port, [])).stdout).toContain("No repository in the main tree.");
    });

    it("hands the daemon's answer on whole with --json", async () => {
        server.reads = [EVERY_STATE];
        for (const args of [["status", "--json"], ["--json"]]) {
            const { code, stdout } = await run(server.port, args);
            expect(code).toBe(0);
            expect(JSON.parse(stdout)).toEqual(EVERY_STATE);
        }
    });

    it("now presses back up at the route the contract declares, for every repository or the one named, and returns at once", async () => {
        server.pressed = statusOf([{ repo: "root", state: "sending", branch: "main", upstream: "origin/main", ahead: 1 }, { repo: "site" }]);
        const all = await run(server.port, ["now"]);
        expect(all.code).toBe(0);
        expect(all.stdout).toContain("root (main → origin/main): sending 1 version now");
        expect(all.stdout).toContain("Started: `backup status` says how it ends, or run this with --wait.");
        const one = await run(server.port, ["now", "--repo", "site"]);
        expect(one.code).toBe(0);
        expect(server.seen).toEqual([
            { at: "POST /git/backup", body: {} },
            { at: "POST /git/backup", body: { repo: "site" } },
        ]);
    });

    it("now --wait follows the push until nothing is going, and says everything is backed up", async () => {
        server.pressed = statusOf([{ repo: "root", state: "waiting", ahead: 2 }]);
        server.reads = [statusOf([{ repo: "root", state: "sending", ahead: 2 }]), statusOf([{ repo: "root", lastBackedUpAt: Date.now() }])];
        const { code, stdout } = await run(server.port, ["now", "--wait"]);
        expect(code).toBe(0);
        expect(stdout).toContain("root (detached HEAD): backed up, last sent just now");
        expect(stdout.trimEnd().split("\n").at(-1)).toBe("Everything is backed up.");
        expect(server.seen.map(({ at }) => at)).toEqual(["POST /git/backup", "GET /git/backup", "GET /git/backup"]);
    });

    it("now --wait exits 1 on a problem, naming the repository and its kind, and answers only for the one named", async () => {
        const clash = { kind: "remote-clash" as const, reason: "CONFLICT (content): Merge conflict in a.txt", paths: ["a.txt"], since: AT, at: AT };
        server.pressed = statusOf([{ repo: "root", state: "sending", ahead: 1 }, { repo: "site", state: "sending", ahead: 1 }]);
        server.reads = [statusOf([{ repo: "root", state: "problem", ahead: 1, problem: clash }, { repo: "site", state: "sending", ahead: 1 }])];
        const all = await run(server.port, ["now", "--wait"], { INTENTIC_BACKUP_WAIT_MS: "300" });
        expect(all.code).toBe(1);
        expect(all.stdout).toContain("    files: a.txt");
        expect(all.stdout.trimEnd().split("\n").at(-1)).toBe("Not backed up: root (remote-clash).");
        // The one named is still going when the (shortened) deadline passes: exit 3, and the other's problem is not its.
        const site = await run(server.port, ["now", "--repo", "site", "--wait"], { INTENTIC_BACKUP_WAIT_MS: "300" });
        expect(site.code).toBe(3);
        expect(site.stdout.trimEnd().split("\n").at(-1)).toBe("Still going after 1 second: site. `backup status` says how it ends.");
    });

    it("now --wait says what is left off the remote when nothing more can go", async () => {
        server.pressed = statusOf([{ repo: "scratch", state: "no-remote" }, { repo: "root" }]);
        server.reads = [server.pressed];
        const { code, stdout } = await run(server.port, ["now", "--wait"]);
        expect(code).toBe(0);
        expect(stdout.trimEnd().split("\n").at(-1)).toBe("Nothing more to send now; not on the remote: scratch (no-remote).");
    });

    it("refuses a repository the main tree does not have, and hands on the daemon's refusal", async () => {
        server.pressed = statusOf([{ repo: "root" }]);
        const missing = await run(server.port, ["now", "--repo", "nowhere"]);
        expect(missing).toEqual({ code: 2, stdout: 'backup: no repository "nowhere" in the main tree: `backup status` names each one\n' });
        server.refusal = { status: 403, body: { error: "agent token not valid for this route" } };
        expect(await run(server.port, ["status"])).toEqual({ code: 2, stdout: "backup: agent token not valid for this route\n" });
    });

    it("explains itself with --help, and refuses what it does not take before the daemon is asked", async () => {
        const help = await run(server.port, ["--help"]);
        expect(help.code).toBe(0);
        expect(help.stdout).toContain("backup — whether this sandbox's work is on its remote");
        expect(help.stdout).toContain("never push it yourself");
        for (const args of [["push"], ["status", "extra"], ["status", "--wait"], ["now", "site"], ["now", "--repo"], ["now", "--force"]]) {
            const { code, stdout } = await run(server.port, args);
            expect({ args, code }).toEqual({ args, code: 2 });
            expect(stdout.startsWith("backup: ")).toBe(true);
        }
        expect(server.seen).toEqual([]);
    });
});
