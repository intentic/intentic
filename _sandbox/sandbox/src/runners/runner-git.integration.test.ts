import { execFile } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { serve, type ServerType } from "@hono/node-server";
import { sleep } from "@intentic/base/async";
import { webStream } from "@intentic/base/web-stream";
import { STATE_DIR } from "@intentic/constants";
import { runnerIncomingRef, type RunnerSyncWork } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { Hono } from "hono";
import type { AgentWorktrees } from "../conversations/worktrees/worktrees.js";
import type { Services } from "../composition.js";
import { createRunnerGitRefsRoute, createRunnerGitRpcRoute } from "./runner-git.routes.js";
import type { RunnerIdentity } from "./runner-identity.js";
import { pushToParent, syncFromParent } from "./runner-sync.js";
import { syncHeld } from "./runner-service.js";

// End-to-end against a real parent: git dirs served over a live socket through the smart-HTTP doors, driven by the
// runner's sync using stock git. A wrong bearer refuses outright, and a push to the checked-out branch is refused by
// git.

const execFileAsync = promisify(execFile);
const git = async (cwd: string, args: string[]): Promise<string> =>
    (await execFileAsync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { cwd })).stdout.trim();

const TOKEN = "irt_test-token";
let parentWork: string;
let parentHistory: string;
let mainBranch: string;
let app: Hono;
let server: ServerType;
let identity: RunnerIdentity;

const worktreesStub = { attached: async () => false, worktreeDir: () => "", withRepoLock: (_repo: string, task: () => Promise<unknown>) => task() } as unknown as AgentWorktrees;

// The parent's git doors, over a repository on its history root or in its workspace.
const doors = (historyRoot: string, root: string): Hono => {
    const services = {
        config: { historyRoot },
        workspace: { root },
        logger: { warn: () => undefined, info: () => undefined },
        runners: { verify: async (presented: string) => (presented === TOKEN ? { kind: "enrolled", id: "test-runner" } : { kind: "unknown" }) },
    } as unknown as Services;
    const routes = new Hono();
    routes.get("/system/runners/git/:repo/info/refs", createRunnerGitRefsRoute(services));
    routes.post("/system/runners/git/:repo/git-upload-pack", createRunnerGitRpcRoute(services, "git-upload-pack"));
    routes.post("/system/runners/git/:repo/git-receive-pack", createRunnerGitRpcRoute(services, "git-receive-pack"));
    return routes;
};

beforeAll(async () => {
    parentWork = mkdtempSync(join(tmpdir(), "runner-parent-work-"));
    parentHistory = mkdtempSync(join(tmpdir(), "runner-parent-hist-"));
    await mkdir(join(parentHistory, "gits"), { recursive: true });
    await git(parentWork, ["init", "--separate-git-dir", join(parentHistory, "gits", "root")]);
    await writeFile(join(parentWork, "readme.md"), "hello from the parent\n");
    await git(parentWork, ["add", "."]);
    await git(parentWork, ["commit", "-m", "first"]);
    mainBranch = await git(parentWork, ["symbolic-ref", "--short", "HEAD"]);
    await git(parentWork, ["branch", "agent/conv1"]);

    app = doors(parentHistory, parentWork);
    server = serve({ fetch: app.fetch, port: 0 });
    const port = (server.address() as AddressInfo).port;
    identity = { parentUrl: `http://127.0.0.1:${port}`, id: "test-runner", token: TOKEN, enrolledAt: 0 };
});

afterAll(() => {
    server.close();
});

const sync = (op: "pull" | "push") => ({
    op,
    conversationId: "conv1",
    branch: "agent/conv1",
    repos: [{ repo: "root", dir: "", mainBranch }],
});

const freshRunner = (): { workspaceRoot: string; historyRoot: string; worktrees: AgentWorktrees } => ({
    workspaceRoot: mkdtempSync(join(tmpdir(), "runner-work-")),
    historyRoot: mkdtempSync(join(tmpdir(), "runner-hist-")),
    worktrees: worktreesStub,
});

test("a wrong token is a refused door, for the advertisement already", async () => {
    await expect(syncFromParent(freshRunner(), { ...identity, token: "not-it" }, sync("pull"), () => undefined)).rejects.toThrow();
});

// A runner whose link dropped raised one uncaught error per chunk still to come in the daemon, and a git that ended
// before it read the whole request raised a write EPIPE.
test("a runner that hangs up mid-answer, or sends more than git reads, raises nothing in the daemon", async () => {
    const raised: unknown[] = [];
    const note = (error: unknown) => void raised.push(error);
    process.on("uncaughtException", note);
    try {
        const headers = { authorization: `Bearer ${TOKEN}` };
        const advertised = await app.request("/system/runners/git/root/info/refs?service=git-upload-pack", { headers });
        await advertised.body?.cancel();
        const refused = await app.request("/system/runners/git/root/git-upload-pack", { method: "POST", headers, body: "not a pkt-line".repeat(500_000) });
        expect(await refused.text()).toBe("");
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(raised).toEqual([]);
    } finally {
        process.off("uncaughtException", note);
    }
});

// Until 2026-12-28 the whole of an rpc had ten minutes, which a first download over a slow link outlived; now only silence
// ends one.
test("an rpc is ended when nothing moves, never for how long it takes", async () => {
    const STALL_MS = 1_000;
    const services = {
        config: { historyRoot: parentHistory },
        workspace: { root: parentWork },
        logger: { warn: () => undefined, info: () => undefined },
        runners: { verify: async () => ({ kind: "enrolled", id: "test-runner" }) },
    } as unknown as Services;
    const door = new Hono();
    door.post("/system/runners/git/:repo/git-upload-pack", createRunnerGitRpcRoute(services, "git-upload-pack", STALL_MS));
    const want = `want ${await git(parentWork, ["rev-parse", mainBranch])}\n`;
    const request = `${(want.length + 4).toString(16).padStart(4, "0")}${want}00000009done\n`;
    const asks = async (pieces: AsyncIterable<Buffer>): Promise<string> => {
        const body = webStream<Uint8Array>(Readable.toWeb(Readable.from(pieces)));
        const init = { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body, duplex: "half" } as RequestInit;
        return await (await door.request("/system/runners/git/root/git-upload-pack", init)).text();
    };

    // Spread byte by byte over twice the limit, the last one only once that is over: a limit on the whole would have ended
    // it before.
    const slowly = async function* (): AsyncGenerator<Buffer> {
        const twiceTheLimit = sleep(2 * STALL_MS);
        for (const byte of request.slice(0, -1)) {
            yield Buffer.from(byte);
            await sleep((2 * STALL_MS) / request.length);
        }
        await twiceTheLimit;
        yield Buffer.from(request.slice(-1));
    };
    expect(await asks(slowly())).toContain("PACK");

    const goneSilent = async function* (): AsyncGenerator<Buffer> {
        yield Buffer.from(request.slice(0, -1));
        await new Promise(() => undefined);
    };
    expect(await asks(goneSilent())).not.toContain("PACK");
});

// The parent says where its lines are as it asks (RunnerSync mainTip, branchTip): two fetches per repo per turn otherwise.
test("a pull makes the mirror, fetches nothing while its tips are the parent's, and follows a main line that moved", async () => {
    const runner = freshRunner();
    const tips = async () => [{ repo: "root", dir: "", mainBranch, mainTip: await git(parentWork, ["rev-parse", mainBranch]), branchTip: await git(parentWork, ["rev-parse", "agent/conv1"]) }];
    await syncFromParent(runner, identity, { ...sync("pull"), repos: await tips() }, () => undefined);
    expect(await git(runner.workspaceRoot, ["symbolic-ref", "--short", "HEAD"])).toBe(mainBranch);
    // The real git dir lives on /history; the working dir just holds a pointer to it.
    expect(existsSync(join(runner.historyRoot, "gits", "root"))).toBe(true);
    expect(await git(runner.workspaceRoot, ["rev-parse", "agent/conv1"])).toBe(await git(parentWork, ["rev-parse", "agent/conv1"]));

    // Nothing reaches the git door: a token it would refuse goes through.
    await syncFromParent(runner, { ...identity, token: "not-it" }, { ...sync("pull"), repos: await tips() }, () => undefined);

    await writeFile(join(parentWork, "moved.md"), "main moved on\n");
    await git(parentWork, ["add", "moved.md"]);
    await git(parentWork, ["commit", "-m", "moved"]);
    const moved = await tips();
    await syncFromParent(runner, identity, { ...sync("pull"), repos: moved }, () => undefined);
    expect(await git(runner.workspaceRoot, ["rev-parse", "HEAD"])).toBe(moved[0]?.mainTip ?? "");
    expect(existsSync(join(runner.workspaceRoot, "moved.md"))).toBe(true);
});

test("a conversation branch the parent has not created yet starts at main", async () => {
    const said: string[] = [];
    await syncFromParent(freshRunner(), identity, { ...sync("pull"), branch: "agent/not-yet" }, (line) => said.push(line));
    expect(said).toContain(`root: the parent has no agent/not-yet yet, starting it at ${mainBranch}`);
});

// The parent hard-resets the conversation onto what a runner pushes back, so a runner that silently started from main
// would hand back a branch without the conversation's earlier turns.
test("a conversation branch that failed to fetch for any other reason fails the sync instead of starting at main", async () => {
    const said: string[] = [];
    await expect(syncFromParent(freshRunner(), identity, { ...sync("pull"), branch: "agent/not a ref" }, (line) => said.push(line))).rejects.toThrow(
        "invalid refspec",
    );
    expect(said.some((line) => line.includes("starting it at"))).toBe(false);
});

// A fan-out dispatches several conversations to one runner at once; each pull must still get through.
test("concurrent pulls into one mirror all succeed", async () => {
    const runner = freshRunner();
    await git(parentWork, ["branch", "-f", "agent/conv2", mainBranch]);
    await git(parentWork, ["branch", "-f", "agent/conv3", mainBranch]);
    const pulls = ["agent/conv1", "agent/conv2", "agent/conv3"].map((branch) =>
        syncFromParent(runner, identity, { ...sync("pull"), branch }, () => undefined),
    );
    await expect(Promise.all(pulls)).resolves.toBeDefined();
    for (const branch of ["agent/conv1", "agent/conv2", "agent/conv3"]) {
        expect(await git(runner.workspaceRoot, ["rev-parse", branch])).toBe(await git(parentWork, ["rev-parse", branch]));
    }
});

// A local-profile parent keeps no gits/<id> on its history root; the door must ask git where the repo actually lives.
test("the door also serves a parent whose repo keeps its in-tree .git, and nothing outside its workspace", async () => {
    const work = mkdtempSync(join(tmpdir(), "runner-local-work-"));
    await git(work, ["init", "-q"]);
    const local = doors(mkdtempSync(join(tmpdir(), "runner-local-hist-")), work);
    const refsOf = (repo: string) =>
        local.request(`/system/runners/git/${encodeURIComponent(repo)}/info/refs?service=git-upload-pack`, { headers: { authorization: `Bearer ${TOKEN}` } });
    const response = await refsOf("root");
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("service=git-upload-pack");
    expect((await refsOf("../../etc")).status).toBe(404);
});

// A runner with conversation `id`'s branch pulled and checked out in a worktree of its own, as a turn there leaves it.
const checkedOut = async (id: string, title?: string) => {
    await git(parentWork, ["branch", "-f", `agent/${id}`, mainBranch]);
    const runner = freshRunner();
    const pull = { ...sync("pull"), conversationId: id, branch: `agent/${id}` };
    await syncFromParent(runner, identity, pull, () => undefined);
    const checkout = join(mkdtempSync(join(tmpdir(), "runner-checkout-")), id);
    await git(runner.workspaceRoot, ["worktree", "add", checkout, `agent/${id}`]);
    const attached = { ...runner, worktrees: { ...worktreesStub, attached: async () => true, worktreeDir: () => checkout }, titleOf: () => title };
    const said: { line: string; work?: RunnerSyncWork }[] = [];
    const say = (line: string, work?: RunnerSyncWork): void => void said.push(work === undefined ? { line } : { line, work });
    return { runner: attached, checkout, pull, push: { ...pull, op: "push" as const }, said, say };
};

// The parent moves a conversation's branch while it waits (as its rebase onto a newer main line does): one commit on top.
const parentMoves = async (id: string, path: string, text: string): Promise<string> => {
    const scratch = mkdtempSync(join(tmpdir(), "parent-move-"));
    await git(parentWork, ["worktree", "add", scratch, `agent/${id}`]);
    await writeFile(join(scratch, path), text);
    await git(scratch, ["add", "."]);
    await git(scratch, ["commit", "-m", `the parent moved ${path}`]);
    const tip = await git(scratch, ["rev-parse", "HEAD"]);
    await git(parentWork, ["worktree", "remove", "--force", scratch]);
    return tip;
};

// 2026-11-04: a pull for a new turn hard-reset a checkout whose previous turn was still working in it on the runner. And
// 2026-11-24: the rescue ref that replaced the reset kept the work on the runner only, and the resumed turn went on
// without it (ginger-v2nz, twice). A pull now commits such work and carries it into the turn.
test("a pull carries work the parent never received into the checkout instead of resetting it away", async () => {
    const { runner, checkout, pull, said, say } = await checkedOut("conv6", "Fix the readme");
    await writeFile(join(checkout, "unpushed.md"), "never pushed\n");
    await git(checkout, ["add", "."]);
    await git(checkout, ["commit", "-m", "unpushed"]);
    const unpushed = await git(checkout, ["rev-parse", "HEAD"]);
    await writeFile(join(checkout, "readme.md"), "edited, never committed\n");

    await syncFromParent(runner, identity, pull, say);

    expect(await readFile(join(checkout, "readme.md"), "utf8")).toBe("edited, never committed\n");
    expect(existsSync(join(checkout, "unpushed.md"))).toBe(true);
    expect(await git(checkout, ["status", "--porcelain"])).toBe("");
    expect(await git(checkout, ["merge-base", "--is-ancestor", unpushed, "HEAD"]).then(() => true, () => false)).toBe(true);
    expect(said.map((entry) => entry.work?.kind).filter((kind) => kind !== undefined)).toEqual(["carried"]);
    expect(said.find((entry) => entry.work !== undefined)?.work?.files).toBe(2);
    expect(await git(runner.workspaceRoot, ["for-each-ref", "refs/runner-rescue/"])).toBe("");
});

// ginger-v2nz's exact shape: edits to tracked files left uncommitted by a failed turn, and the parent's branch rebased
// onto a newer main line while the conversation waited. The edits are replayed onto the parent's branch.
test("a pull replays the work the parent never received onto a branch the parent moved while it waited", async () => {
    const { runner, checkout, pull, said, say } = await checkedOut("conv7");
    await writeFile(join(checkout, "readme.md"), "a failed turn's edit\n");
    const moved = await parentMoves("conv7", "other.md", "main moved on\n");

    await syncFromParent(runner, identity, pull, say);

    expect(await readFile(join(checkout, "readme.md"), "utf8")).toBe("a failed turn's edit\n");
    expect(await readFile(join(checkout, "other.md"), "utf8")).toBe("main moved on\n");
    expect(await git(checkout, ["merge-base", "--is-ancestor", moved, "HEAD"]).then(() => true, () => false)).toBe(true);
    const carried = said.find((entry) => entry.work !== undefined)?.work;
    expect(carried?.kind).toBe("carried");
    expect(carried?.sha).toBe(await git(checkout, ["rev-parse", "HEAD"]));
});

test("work that does not replay onto the parent's moved branch stays in the checkout, and the next push brings it home", async () => {
    const { runner, checkout, pull, push, said, say } = await checkedOut("conv8");
    await writeFile(join(checkout, "readme.md"), "the runner's edit\n");
    const moved = await parentMoves("conv8", "readme.md", "the parent's own edit\n");

    await syncFromParent(runner, identity, pull, say);

    expect(await readFile(join(checkout, "readme.md"), "utf8")).toBe("the runner's edit\n");
    expect(await git(checkout, ["status", "--porcelain"])).toBe("");
    const kept = said.find((entry) => entry.work !== undefined)?.work;
    expect(kept).toMatchObject({ kind: "kept", parentTip: moved, files: 1 });
    await pushToParent(runner, identity, push, () => undefined);
    expect(await git(parentWork, ["show", `${runnerIncomingRef("conv8")}:readme.md`])).toBe("the runner's edit");
});

// What a build before `sync-keeps-work` set aside on the runner stayed there: ginger-v2nz's two snapshots, sage-xrd4's and
// sub-honey-w8qw's were found by hand on omen's disk. The next sync sends each home under the same name and drops it there.
test("a snapshot an earlier build set aside is sent home, said with what it holds, and dropped from the runner", async () => {
    const { runner, checkout, pull, said, say } = await checkedOut("conv9");
    await writeFile(join(checkout, "readme.md"), "set aside by an older build\n");
    const snapshot = await git(checkout, ["stash", "create", "undelivered work of conv9"]);
    await git(checkout, ["checkout", "--", "readme.md"]);
    const ref = "refs/runner-rescue/conv9/1795555026774";
    await git(runner.workspaceRoot, ["update-ref", ref, snapshot]);

    await syncFromParent(runner, identity, pull, say);

    expect(await git(parentWork, ["rev-parse", ref])).toBe(snapshot);
    expect(await git(runner.workspaceRoot, ["for-each-ref", "refs/runner-rescue/conv9/"])).toBe("");
    const rescue = said.find((entry) => entry.work?.kind === "rescue")?.work;
    expect(rescue).toMatchObject({ kind: "rescue", repo: "root", sha: snapshot, files: 1, ref, at: 1795555026774 });
    expect(await git(parentWork, ["show", `${rescue?.base}:readme.md`])).toBe("hello from the parent");
});

test("a push of a branch the parent already has makes no push", async () => {
    const { runner, push, said, say } = await checkedOut("conv10");
    await pushToParent(runner, identity, push, say);
    expect(said.filter((entry) => entry.line.includes("pushing"))).toEqual([]);
    await expect(git(parentWork, ["rev-parse", runnerIncomingRef("conv10")])).rejects.toThrow();
});

// 2026-11-23: a failed or stopped turn never reaches the land that commits a checkout's leftovers, so its push carried
// the branch's tip alone, and the next pull moved its edits to a rescue ref on the runner. The push commits them first.
test("a push commits what the turn left uncommitted in its checkout before delivering the branch", async () => {
    const { runner, checkout, push } = await checkedOut("conv4", "Fix the readme");
    await writeFile(join(checkout, "readme.md"), "edited by a turn that failed\n");
    await writeFile(join(checkout, "new.md"), "untracked\n");

    await pushToParent(runner, identity, push, () => undefined);

    const delivered = runnerIncomingRef("conv4");
    expect(await git(parentWork, ["show", `${delivered}:readme.md`])).toBe("edited by a turn that failed");
    expect(await git(parentWork, ["show", `${delivered}:new.md`])).toBe("untracked");
    expect(await git(parentWork, ["log", "-1", "--format=%s", delivered])).toBe("Agent: Fix the readme");
    expect(await git(checkout, ["status", "--porcelain"])).toBe("");
});

test("a leftover commit failure fails the sync instead of reporting the branch's commits as complete delivery", async () => {
    const { runner, checkout, push } = await checkedOut("conv-leftover-failure", "Fix the readme");
    await writeFile(join(checkout, "new.md"), "uncommitted\n");
    const gitDir = await git(checkout, ["rev-parse", "--git-dir"]);
    const index = join(gitDir, "index");
    await rm(index, { force: true });
    await mkdir(index);

    await expect(pushToParent(runner, identity, push, () => undefined)).rejects.toThrow();
    await expect(git(parentWork, ["rev-parse", runnerIncomingRef("conv-leftover-failure")])).rejects.toThrow();
    expect(await readFile(join(checkout, "new.md"), "utf8")).toBe("uncommitted\n");
});

test("the checked-out main branch refuses a push outright", async () => {
    const { checkout } = await checkedOut("conv11");
    await writeFile(join(checkout, "work.md"), "what the runner did\n");
    await git(checkout, ["add", "."]);
    await git(checkout, ["commit", "-m", "runner work"]);
    const env = { ...process.env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: `Authorization: Bearer ${TOKEN}` };
    await expect(execFileAsync("git", ["push", `${identity.parentUrl}/system/runners/git/root`, `+HEAD:refs/heads/${mainBranch}`], { cwd: checkout, env })).rejects.toThrow(
        "refusing to update checked out branch",
    );
});

// Review, 2026-11-23: a push while the runner's turn is still running (the parent stopped following it, or its link
// dropped) must not commit the checkout mid-write: the branch's tip goes alone, and the edits stay where they are.
test("a push while the runner's turn still runs delivers the branch's tip alone and leaves the checkout as it is", async () => {
    const { runner, checkout, push } = await checkedOut("conv5");
    await writeFile(join(checkout, "done.md"), "committed by the turn\n");
    await git(checkout, ["add", "."]);
    await git(checkout, ["commit", "-m", "the turn's commit"]);
    await writeFile(join(checkout, "readme.md"), "half written\n");
    const tip = await git(checkout, ["rev-parse", "HEAD"]);
    const live = { held: () => ({ state: "live" as const, events: 1, acked: 0 }), settle: async () => undefined, delivered: () => undefined };

    for await (const line of syncHeld(live, runner, identity, push)) {
        void line;
    }

    expect(await git(parentWork, ["rev-parse", runnerIncomingRef("conv5")])).toBe(tip);
    expect(await git(checkout, ["status", "--porcelain"])).toBe("M readme.md");
});

// The shinobi-society audit (2026-11-17): every runner placement failed with "Your local changes ... would be overwritten
// by checkout: .intentic/config/capabilities.json", the runner's own daemon having written its definition into the
// mirror. The pull now keeps such edits and goes on: the runner's own definition files stay as the runner wrote them,
// and anything else edited there is kept under a rescue ref rather than lost.
test("a pull survives uncommitted edits in the mirror, keeping the runner's own definition files and rescuing the rest", async () => {
    const capabilities = join(STATE_DIR, "config", "capabilities.json");
    await mkdir(join(parentWork, STATE_DIR, "config"), { recursive: true });
    await writeFile(join(parentWork, capabilities), '{"from":"parent-1"}\n');
    await git(parentWork, ["add", "."]);
    await git(parentWork, ["commit", "-m", "capabilities"]);
    const runner = freshRunner();
    await syncFromParent(runner, identity, sync("pull"), () => undefined);

    await writeFile(join(runner.workspaceRoot, capabilities), '{"from":"runner"}\n');
    await writeFile(join(runner.workspaceRoot, "readme.md"), "a person's edit on the runner\n");
    await writeFile(join(parentWork, capabilities), '{"from":"parent-2"}\n');
    await writeFile(join(parentWork, "readme.md"), "the parent's readme, moved on\n");
    await git(parentWork, ["commit", "-am", "both moved"]);

    const said: string[] = [];
    await syncFromParent(runner, identity, sync("pull"), (line) => void said.push(line));
    expect(await git(runner.workspaceRoot, ["rev-parse", "HEAD"])).toBe(await git(parentWork, ["rev-parse", mainBranch]));
    expect(await readFile(join(runner.workspaceRoot, capabilities), "utf8")).toBe('{"from":"runner"}\n');
    expect(await readFile(join(runner.workspaceRoot, "readme.md"), "utf8")).toBe("the parent's readme, moved on\n");
    expect(said.filter((line) => line.includes("kept uncommitted edits"))).toHaveLength(1);
    const kept = await git(runner.workspaceRoot, ["for-each-ref", "--format=%(objectname)", "refs/runner-rescue/main-line/"]);
    expect(await git(runner.workspaceRoot, ["show", `${kept}:readme.md`])).toBe("a person's edit on the runner");

    // The runner's own files alone are put back as they were and keep nothing: it rewrites them on every pull, and each
    // made a rescue ref and a line before (2026-11-24).
    await writeFile(join(runner.workspaceRoot, capabilities), '{"from":"runner, again"}\n');
    const own: string[] = [];
    await syncFromParent(runner, identity, sync("pull"), (line) => void own.push(line));
    expect(own.filter((line) => line.includes("kept uncommitted edits"))).toEqual([]);
    expect(await readFile(join(runner.workspaceRoot, capabilities), "utf8")).toBe('{"from":"runner, again"}\n');

    // A clean mirror keeps nothing.
    await git(runner.workspaceRoot, ["checkout", "--", capabilities]);
    const again: string[] = [];
    await syncFromParent(runner, identity, sync("pull"), (line) => void again.push(line));
    expect(again.filter((line) => line.includes("kept uncommitted edits"))).toEqual([]);
});

// The same audit's first placements: the runner's daemon writes its definition into /work before the mirror's first
// pull, when the mirror tracks nothing yet, and the checkout refused with "untracked working tree files would be
// overwritten". The pull keeps the runner's own files as it wrote them and goes on.
test("a first pull into a mirror the runner's daemon already wrote its definition into goes on, keeping the runner's files", async () => {
    const capabilities = join(STATE_DIR, "config", "capabilities.json");
    expect(await git(parentWork, ["ls-files", "--", capabilities])).toBe(capabilities);
    const runner = freshRunner();
    await mkdir(join(runner.workspaceRoot, STATE_DIR, "config"), { recursive: true });
    await writeFile(join(runner.workspaceRoot, capabilities), '{"from":"runner, before any pull"}\n');

    await syncFromParent(runner, identity, sync("pull"), () => undefined);

    expect(await git(runner.workspaceRoot, ["rev-parse", "HEAD"])).toBe(await git(parentWork, ["rev-parse", mainBranch]));
    expect(await readFile(join(runner.workspaceRoot, capabilities), "utf8")).toBe('{"from":"runner, before any pull"}\n');
    // Tracked from here on, so the next pull keeps it the way it keeps any edit of the runner's own files.
    await syncFromParent(runner, identity, sync("pull"), () => undefined);
    expect(await readFile(join(runner.workspaceRoot, capabilities), "utf8")).toBe('{"from":"runner, before any pull"}\n');
});
