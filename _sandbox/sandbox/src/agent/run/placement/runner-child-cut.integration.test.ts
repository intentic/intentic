import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { serve, type ServerType } from "@hono/node-server";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { runnerContract } from "@intentic/sandbox-contract/contracts/runner.contract";
import { RUNNER_CAPABILITIES, type RunnerTurn } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { implement } from "@orpc/server";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import { childActor } from "../../../auth/principal.js";
import type { Services } from "../../../composition.js";
import { beginTurn } from "../../../conversations/actor/conversation-actors.testing.js";
import { isIsolated } from "../../../conversations/registry/agents-store.js";
import { noIsolation } from "../../../conversations/worktrees/isolation.testing.js";
import { type AgentWorktrees, createAgentWorktrees } from "../../../conversations/worktrees/worktrees.js";
import { ensureRootRepo } from "../../../git/remote/root-repo.js";
import { collect } from "../../../harness/route-client.testing.js";
import { recordingTurnStores, services as routeServices } from "../../../harness/route-services.testing.js";
import { testConfig } from "../../../env.config.testing.js";
import { createLogger } from "../../../logger.js";
import { createPerfTracker } from "../../../system/resources/perf.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import { streamAgent } from "../stream-agent.js";
import { type OrpcLink, orpcLink } from "../../../peers/orpc-link.testing.js";
import { createRemoteTurns } from "../../../runners/held-turns/remote-turns.js";
import { CHILDREN } from "../../subagents/child-records.js";
import { childRecordOf } from "../../subagents/child-spec.js";
import { RUNNER_PREP_FAILED } from "../../../runners/runner-dispatch.js";
import { createRunnerGitRefsRoute, createRunnerGitRpcRoute } from "../../../runners/runner-git.routes.js";
import type { RunnerIdentity } from "../../../runners/runner-identity.js";
import type { RunnerClient } from "../../../runners/runner-peer.js";
import { syncHeld, turnOf } from "../../../runners/runner-service.js";
import type { RunnerSyncDeps } from "../../../runners/runner-sync.js";

/* A SPAWNED CHILD PLACED ON A RUNNER STARTS ON ITS PARENT'S WORK, as a local child does (2026-12-08: children on
   omen-runner kept reporting a checkout cut from the bare main line, without the work their parent and its other children
   had uncommitted). Both halves are real: this sandbox's checkouts and its git door over a live socket, the runner's sync
   pulling the child's branch through it and pushing it back; only the runner's turn is a double, which opens a checkout
   on the branch it was sent, as the runner's own pinned turn does, reads it and writes the child's work. */

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]): Promise<string> =>
    (await exec("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args])).stdout.trim();
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const perf = createPerfTracker(logger);
const TOKEN = "irt_child-cut";
const PARENT = "p1";
const CHILD = "sub-c1";

const tempDirs: string[] = [];
const servers: ServerType[] = [];
const links: OrpcLink<RunnerClient>[] = [];
afterEach(async () => {
    for (const link of links.splice(0)) {
        link.close();
    }
    for (const server of servers.splice(0)) {
        server.close();
    }
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const notHere = (): never => {
    throw new Error("not called by a dispatch");
};

const tempDir = async (prefix: string): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
};

// What the runner's turn saw in the checkout it opened on the branch it was sent, by file, and the turn it was sent.
interface RunnerTurnSeen {
    readonly turn: RunnerTurn;
    readonly files: Readonly<Record<string, string | undefined>>;
}

// This sandbox: a workspace whose main line holds app.ts, its git door served over a live socket, and a parent
// conversation with a checkout of its own.
const sandbox = async () => {
    const root = await tempDir("runner-child-cut-");
    const work = join(root, "work");
    const historyRoot = join(root, "history");
    const workspace = workspacePaths(work);
    await mkdir(work, { recursive: true });
    await ensureRootRepo(workspace, historyRoot);
    await writeFile(join(work, "app.ts"), "line one\nline two\n");
    await git(work, "add", "-A");
    await git(work, "commit", "-q", "-m", "baseline");
    const worktrees = createAgentWorktrees({ workspace, worktreesRoot: join(historyRoot, "worktrees"), historyRoot, isolation: noIsolation(work, historyRoot), logger, perf });

    const door = unstubbed<Services>("git door", {
        config: { ...testConfig, historyRoot },
        workspace,
        logger,
        runners: unstubbed<Services["runners"]>("runners", { verify: async (presented) => (presented === TOKEN ? { kind: "enrolled", id: "r-1", card: "r-1" } : { kind: "unknown" }) }),
    });
    const app = new Hono();
    app.get("/system/runners/git/:repo/info/refs", createRunnerGitRefsRoute(door));
    app.post("/system/runners/git/:repo/git-upload-pack", createRunnerGitRpcRoute(door, "git-upload-pack"));
    app.post("/system/runners/git/:repo/git-receive-pack", createRunnerGitRpcRoute(door, "git-receive-pack"));
    const server = serve({ fetch: app.fetch, port: 0 });
    servers.push(server);
    // SAFETY: a server listening on a TCP port answers its address as an AddressInfo.
    const { port } = server.address() as AddressInfo;
    const identity: RunnerIdentity = { parentUrl: `http://127.0.0.1:${port}`, id: "r-1", token: TOKEN, enrolledAt: 0 };
    return { work, historyRoot, workspace, worktrees, identity };
};

// The runner: a mirror of its own, synced by the runner's real sync, and a turn that opens a checkout on the branch it
// was sent (as the runner's worktree placement does with an existing branch), reads `reads` there and writes `writes`.
const runner = async (identity: RunnerIdentity) => {
    const runnerWork = await tempDir("runner-child-cut-runner-work-");
    const runnerHistory = await tempDir("runner-child-cut-runner-hist-");
    const checkoutOf = (id: string): string => join(runnerHistory, "worktrees", id);
    const worktrees: RunnerSyncDeps["worktrees"] = {
        attached: async (id) => existsSync(join(checkoutOf(id), ".git")) && (await git(checkoutOf(id), "rev-parse", "--abbrev-ref", "HEAD")) === `agent/${id}`,
        worktreeDir: (id) => checkoutOf(id),
        withRepoLock: (_repo, task) => task(),
    };
    const deps: RunnerSyncDeps = { workspaceRoot: runnerWork, historyRoot: runnerHistory, worktrees };
    const remoteTurns = createRemoteTurns();
    const seen: RunnerTurnSeen[] = [];
    const pulls: string[] = [];
    let reads: readonly string[] = [];
    let writes: Readonly<Record<string, string>> = {};
    let fails = false;
    const os = implement(runnerContract);
    const router = os.router({
        heldTurn: os.heldTurn.handler(() => ({ state: "none" as const, events: 0, acked: 0 })),
        ackTurn: os.ackTurn.handler(() => ({ ok: true })),
        listArtifacts: os.listArtifacts.handler(() => ({ files: [] })),
        listOutputs: os.listOutputs.handler(() => ({ files: [] })),
        listReferenceShelf: os.listReferenceShelf.handler(() => ({ entries: [], skipped: [] })),
        readReferenceShelfFile: os.readReferenceShelfFile.handler(() => ({ bytesBase64: "", size: 0 })),
        writeReferenceShelfFile: os.writeReferenceShelfFile.handler(() => ({ ok: true })),
        writeReferenceShelfLink: os.writeReferenceShelfLink.handler(() => ({ ok: true })),
        removeReferenceShelfEntries: os.removeReferenceShelfEntries.handler(() => ({ ok: true })),
        estimateTrim: os.estimateTrim.handler(() => ({ estimate: undefined })),
        nextMessage: os.nextMessage.handler(() => ({})),
        checkpoint: os.checkpoint.handler(() => ({ checkpoint: undefined })),
        followMainLines: os.followMainLines.handler(() => ({ ok: true })),
        syncWorkspace: os.syncWorkspace.handler(({ input }) => {
            if (input.op === "pull") {
                pulls.push(input.conversationId);
            }
            return syncHeld(remoteTurns, deps, identity, input);
        }),
        runTurn: os.runTurn.handler(({ input: turn }) =>
            (async function* (): AsyncGenerator<AgentEvent> {
                const checkout = checkoutOf(turn.conversationId);
                if (!existsSync(checkout)) {
                    await git(runnerWork, "worktree", "add", "-q", checkout, turn.branch);
                }
                const files: Record<string, string | undefined> = {};
                for (const path of reads) {
                    files[path] = existsSync(join(checkout, path)) ? await readFile(join(checkout, path), "utf8") : undefined;
                }
                seen.push({ turn, files });
                for (const [path, text] of Object.entries(writes)) {
                    await writeFile(join(checkout, path), text);
                }
                yield fails ? { kind: "error", message: "the runner's turn failed" } : { kind: "delta", text: "done here" };
                yield { kind: "done" };
            })(),
        ),
        attachTurn: os.attachTurn.handler(notHere),
        interrupt: os.interrupt.handler(notHere),
        readPage: os.readPage.handler(notHere),
        readArtifact: os.readArtifact.handler(notHere),
        readPageMedia: os.readPageMedia.handler(notHere),
        ping: os.ping.handler(() => ({ ok: true })),
        describe: os.describe.handler(notHere),
        reply: os.reply.handler(notHere),
        editorPresence: os.editorPresence.handler(notHere),
        steer: os.steer.handler(notHere),
        applyDefinition: os.applyDefinition.handler(notHere),
        followRules: os.followRules.handler(() => ({ ok: true })),
        present: os.present.handler(notHere),
        declareNix: os.declareNix.handler(notHere),
        runCommand: os.runCommand.handler(notHere),
        cancelCommand: os.cancelCommand.handler(notHere),
        attachCommand: os.attachCommand.handler(notHere),
        ackCommand: os.ackCommand.handler(notHere),
        feed: os.feed.handler(notHere),
        browsers: os.browsers.handler(notHere),
        openBrowser: os.openBrowser.handler(notHere),
        closeBrowser: os.closeBrowser.handler(notHere),
        closeBrowserPage: os.closeBrowserPage.handler(notHere),
        desktop: os.desktop.handler(notHere),
        stopJob: os.stopJob.handler(notHere),
        stopWatching: os.stopWatching.handler(notHere),
        vetPort: os.vetPort.handler(notHere),
        revoke: os.revoke.handler(notHere),
        browserTab: os.browserTab.handler(notHere),
    });
    // Over a real socket, so what the turn is sent is what the contract carries.
    const link = await orpcLink<RunnerClient>(router);
    links.push(link);
    const { client } = link;
    return {
        client,
        seen,
        pulls,
        // What the next turn reads and writes in its checkout, and whether it then fails.
        next: (read: readonly string[], write: Readonly<Record<string, string>> = {}, failing = false): void => {
            reads = read;
            writes = write;
            fails = failing;
        },
    };
};

// What the runner's hello names, which a test may change between turns (a runner replaced by another build).
interface Announcing {
    current: readonly string[];
}

// The parent sandbox's services, its runner announcing `capabilities` (every guarantee of this build unless a test says).
const parentServices = (made: Awaited<ReturnType<typeof sandbox>>, client: RunnerClient, capabilities: Announcing = { current: RUNNER_CAPABILITIES }): Services =>
    routeServices({
        ...recordingTurnStores().overrides,
        agentWorktrees: made.worktrees,
        config: { ...testConfig, historyRoot: made.historyRoot },
        workspace: made.workspace,
        runners: unstubbed<Services["runners"]>("runners", { enrolled: async () => true, list: async () => [] }),
        runnerHub: unstubbed<Services["runnerHub"]>("runnerHub", {
            client: () => client,
            announce: () => undefined,
            state: () => ({ online: true, announced: { version: "test", image: "dev", capabilities: [...capabilities.current] } }),
        }),
    });

// The parent conversation, begun, with a checkout of its own on the main line.
const parentWithCheckout = async (s: Services, worktrees: AgentWorktrees): Promise<string> => {
    await beginTurn(s.conversations, { conversationId: PARENT, isolated: true, prompt: "orchestrate", profile: { agent: "claude", harness: "native" } }, 1);
    const { cwd, repos } = await worktrees.ensure(PARENT, []);
    await s.agents.recordWorktree(PARENT, repos);
    return cwd;
};

// One turn of the child, placed on the runner by its parent.
const childTurn = (s: Services, prompt: string): Promise<AgentEvent[]> =>
    collect(streamAgent(s, { prompt, conversationId: CHILD, isolated: true, actor: childActor(PARENT), placement: { kind: "runner", id: "r-1" } }, undefined));

// Where the child's conversation stands on this sandbox.
const placementOf = (s: Services) => {
    const entry = s.agents.entry(CHILD);
    return entry !== undefined && isIsolated(entry) ? entry.placement : undefined;
};

const errors = (frames: readonly AgentEvent[]): string[] => frames.flatMap((frame) => (frame.kind === "error" ? [frame.message] : []));

test("a child placed on a runner works on its parent's uncommitted work and on what lands there later, and only its own work goes back", async () => {
    const made = await sandbox();
    const remote = await runner(made.identity);
    const s = parentServices(made, remote.client);
    const parent = await parentWithCheckout(s, made.worktrees);
    await writeFile(join(parent, "app.ts"), "line one\nline two PARENT\n");
    remote.next(["app.ts"], { "child.ts": "export const child = 1;\n" });
    expect(errors(await childTurn(s, "first slice"))).toEqual([]);
    // Cut from the parent's checkout, as a local child is, and pinned there on the runner.
    expect(remote.seen[0]?.files).toEqual({ "app.ts": "line one\nline two PARENT\n" });
    const opened = placementOf(s);
    expect(opened?.parent).toBe(PARENT);
    expect(remote.seen[0]?.turn.worktreeBase).toEqual([{ repo: "root", base: opened?.repos[0]?.base ?? "no cut" }]);
    // Meanwhile a sibling's work lands into the parent's checkout, uncommitted, and the parent edits on.
    await writeFile(join(parent, "sibling.ts"), "export const sibling = true;\n");
    await writeFile(join(parent, "app.ts"), "line one\nline two PARENT\nline three PARENT\n");
    remote.next(["sibling.ts", "app.ts", "child.ts"], { "child2.ts": "export const child2 = 2;\n" });

    const frames = await childTurn(s, "second slice, on your siblings' work");

    expect(errors(frames)).toEqual([]);
    expect(remote.seen[1]?.files).toEqual({
        "sibling.ts": "export const sibling = true;\n",
        "app.ts": "line one\nline two PARENT\nline three PARENT\n",
        "child.ts": "export const child = 1;\n",
    });
    // Said where the branch moved, as a local child's caught-up turn says it.
    expect(frames.some((frame) => frame.kind === "worktree" && frame.remote === "r-1" && frame.sync !== undefined && frame.sync.commits > 0)).toBe(true);
    expect(remote.seen[1]?.turn.worktreeBase).toEqual([{ repo: "root", base: placementOf(s)?.repos[0]?.base ?? "no base" }]);
    // The child's second piece of work lands beside everything the parent holds, none of it undone or doubled.
    expect(await readFile(join(parent, "child2.ts"), "utf8")).toBe("export const child2 = 2;\n");
    expect(await readFile(join(parent, "child.ts"), "utf8")).toBe("export const child = 1;\n");
    expect(await readFile(join(parent, "sibling.ts"), "utf8")).toBe("export const sibling = true;\n");
    expect(await readFile(join(parent, "app.ts"), "utf8")).toBe("line one\nline two PARENT\nline three PARENT\n");
    // Nothing of it in the main tree.
    expect(existsSync(join(made.work, "child.ts"))).toBe(false);
    expect(await readFile(join(made.work, "app.ts"), "utf8")).toBe("line one\nline two\n");

    // What a turn that failed left half done stays on the child's own branch.
    remote.next([], { "half.ts": "export const half =\n" }, true);
    expect(errors(await childTurn(s, "third slice"))).toEqual(["the runner's turn failed"]);
    expect(existsSync(join(made.worktrees.worktreeDir(CHILD, "root"), "half.ts"))).toBe(true);
    expect(existsSync(join(parent, "half.ts"))).toBe(false);
});

test("a runner without pinned turns gets a child cut from the main line, as before, and no pin", async () => {
    const made = await sandbox();
    const remote = await runner(made.identity);
    const capabilities: Announcing = { current: ["sync-keeps-work"] };
    const s = parentServices(made, remote.client, capabilities);
    const parent = await parentWithCheckout(s, made.worktrees);
    await writeFile(join(parent, "app.ts"), "line one\nline two PARENT\n");
    remote.next(["app.ts"]);

    expect(errors(await childTurn(s, "on an old runner"))).toEqual([]);
    // It would rebase the branch onto its own main line, so the child is not cut from the parent there.
    expect(remote.seen[0]?.files).toEqual({ "app.ts": "line one\nline two\n" });
    expect(remote.seen[0]?.turn.worktreeBase).toBeUndefined();
    expect(placementOf(s)).toMatchObject({ repos: [{ repo: "root" }] });
    expect(placementOf(s)?.parent).toBeUndefined();
});

test("a child cut from its parent is refused by a runner that would rebase it, before anything is pulled there", async () => {
    const made = await sandbox();
    const remote = await runner(made.identity);
    const capabilities: Announcing = { current: RUNNER_CAPABILITIES };
    const s = parentServices(made, remote.client, capabilities);
    const parent = await parentWithCheckout(s, made.worktrees);
    await writeFile(join(parent, "app.ts"), "line one\nline two PARENT\n");
    remote.next(["app.ts"]);
    expect(errors(await childTurn(s, "first"))).toEqual([]);
    // The runner is replaced by an older build.
    capabilities.current = ["sync-keeps-work"];

    const refused = errors(await childTurn(s, "second"));

    expect(refused).toHaveLength(1);
    expect(refused[0]).toStartWith(`${RUNNER_PREP_FAILED}: the runner "r-1" runs an older build (test)`);
    expect(remote.pulls).toEqual([CHILD]);
    expect(remote.seen).toHaveLength(1);
});

// The runner holds no record of the child, so before 2026-12-28 its turn ran there as one nobody spawned.
test("a turn on a runner is sent how deep its conversation sits under the spawns above it, and nothing where nobody spawned it", async () => {
    const made = await sandbox();
    const remote = await runner(made.identity);
    const s = parentServices(made, remote.client);
    await parentWithCheckout(s, made.worktrees);
    remote.next(["app.ts"]);
    expect(errors(await childTurn(s, "before anyone recorded it as spawned"))).toEqual([]);
    s.conversations.holdings(CHILDREN).hold(PARENT, CHILD, childRecordOf({ prompt: "go", provider: "claude", model: "claude-sonnet-4-6" }, 2), CHILD);
    expect(errors(await childTurn(s, "as a child of a child"))).toEqual([]);
    expect(remote.seen.map(({ turn }) => turn.spawnDepth)).toEqual([undefined, 2]);
});

test("the runner reads how deep a child sits off the dispatch, not as a field of its turn", () => {
    const sent: RunnerTurn = { conversationId: CHILD, principalChain: { kind: "open" }, branch: `agent/${CHILD}`, prompt: "go", provider: "claude", harness: "native", spawnDepth: 1 };
    expect(turnOf(sent).turn).not.toHaveProperty("spawnDepth");
});

test("the runner pins a turn sent with a base, so its own main line never rebases it", () => {
    const base = [{ repo: "root", base: "abc1234" }];
    const sent: RunnerTurn = { conversationId: CHILD, principalChain: { kind: "open" }, branch: `agent/${CHILD}`, prompt: "go", provider: "claude", harness: "native", worktreeBase: base };
    expect(turnOf(sent).turn?.worktreeBase).toEqual(base);
    expect(turnOf({ ...sent, worktreeBase: undefined }).turn?.worktreeBase).toBeUndefined();
});
