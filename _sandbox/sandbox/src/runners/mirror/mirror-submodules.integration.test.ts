import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve, type ServerType } from "@hono/node-server";
import type { RunnerSync } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { Hono } from "hono";
import type { Services } from "../../composition.js";
import { noIsolation } from "../../conversations/worktrees/isolation.testing.js";
import { addAsTurn, commit, logger, read, removeWorlds, repository, sh, status, type World, world, write } from "../../conversations/worktrees/lifecycle/submodules.testing.js";
import { type AgentWorktrees, createAgentWorktrees } from "../../conversations/worktrees/worktrees.js";
import { isolatedAgent } from "../../conversations/registry/agents-store.testing.js";
import { landAgent } from "../../conversations/land/land.js";
import { commitWorktreeRemainder } from "../../git/remote/root-repo.js";
import { createPerfTracker } from "../../system/resources/perf.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { pullOf, pushHome, syncRepos } from "../runner-dispatch.js";
import { createRunnerGitRefsRoute, createRunnerGitRpcRoute } from "../runner-git.routes.js";
import type { RunnerIdentity } from "../runner-identity.js";
import { syncHeld } from "../runner-service.js";
import { syncFromParent } from "../runner-sync.js";

// A conversation whose turns run on a runner, in a project with submodules: what the parent's main folder has of them is in
// its checkout there, and what it commits, adds or removes there is the parent's to land. Two sandboxes' folders over
// the parent's own git door; the submodules' servers are gone.

const TOKEN = "irt_test-token";
let server: ServerType;
let at: World;
let identity: RunnerIdentity;
// What the door was asked for, by a fetch or a push each.
let asked: string[];

interface Runner {
    readonly workspaceRoot: string;
    readonly historyRoot: string;
    readonly worktrees: AgentWorktrees;
}
const runners: string[] = [];
const newRunner = async (): Promise<Runner> => {
    const base = await mkdtemp(join(tmpdir(), "submodules-runner-"));
    runners.push(base);
    const [workspaceRoot, historyRoot] = [join(base, "work"), join(base, "history")];
    await mkdir(workspaceRoot);
    await mkdir(join(historyRoot, "gits"), { recursive: true });
    const worktrees = createAgentWorktrees({
        workspace: workspacePaths(workspaceRoot),
        worktreesRoot: join(historyRoot, "worktrees"),
        historyRoot,
        isolation: noIsolation(workspaceRoot, historyRoot),
        logger,
        perf: createPerfTracker(logger),
        relocateGitDirs: () => true,
    });
    return { workspaceRoot, historyRoot, worktrees };
};

const serveParent = async (options: Parameters<typeof world>[0] = {}): Promise<void> => {
    at = await world(options);
    const services = {
        config: { historyRoot: at.historyRoot },
        workspace: { root: at.work },
        logger,
        runners: { verify: async (presented: string) => (presented === TOKEN ? { kind: "enrolled", id: "r1" } : { kind: "unknown" }) },
    } as unknown as Services;
    const app = new Hono();
    asked = [];
    app.get("/system/runners/git/:repo/info/refs", async (context) => {
        asked.push(`${context.req.query("service") === "git-receive-pack" ? "push" : "fetch"} ${decodeURIComponent(context.req.param("repo"))}`);
        return createRunnerGitRefsRoute(services)(context);
    });
    app.post("/system/runners/git/:repo/git-upload-pack", createRunnerGitRpcRoute(services, "git-upload-pack"));
    app.post("/system/runners/git/:repo/git-receive-pack", createRunnerGitRpcRoute(services, "git-receive-pack"));
    server = serve({ fetch: app.fetch, port: 0 });
    identity = { parentUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, id: "r1", token: TOKEN, enrolledAt: 0 };
};

afterEach(async () => {
    server.close();
    await removeWorlds();
    await Promise.all(runners.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// Reads and empties what was asked of submodules since the last look.
const ofSubmodules = (): string[] => asked.splice(0).filter((each) => each.includes("//"));

type Placed = Awaited<ReturnType<World["ensure"]>>;

const syncOf = async (op: "pull" | "push", { repos, branch }: Placed): Promise<RunnerSync> => ({ op, conversationId: "c1", branch, repos: await syncRepos({ agentWorktrees: at.worktrees }, { repos }) });

// A turn's opening there: the pull, then the checkout as any turn's start makes it.
const opened = async (runner: Runner, placed: Placed, said: string[] = []): Promise<{ readonly app: string; readonly lib: string }> => {
    const pull = await pullOf({ logger, agentWorktrees: at.worktrees, workspace: { root: at.work } }, await syncOf("pull", placed));
    await syncFromParent(runner, identity, pull, (line) => void said.push(line));
    const { cwd } = await runner.worktrees.ensure("c1", placed.repos);
    return { app: join(cwd, "app"), lib: join(cwd, "app/libs/lib") };
};

const idle = { held: () => ({ state: "none", events: 0, acked: 0 }), settle: async () => undefined, delivered: () => undefined } as unknown as Parameters<typeof syncHeld>[0];

// The branch home after a turn, and the parent's own checkout moved onto it.
const delivered = async (runner: Runner, placed: Placed): Promise<string | undefined> => {
    const door = { syncWorkspace: async (sync: RunnerSync) => syncHeld(idle, runner, identity, sync) };
    return (await pushHome({ logger, agentWorktrees: at.worktrees }, door, await syncOf("push", placed), placed, new Map())).failure;
};

test("a conversation on a runner has the submodules its parent's main folder has, and asks for them once", async () => {
    await serveParent();
    const placed = await at.ensure("c1");
    const runner = await newRunner();
    const there = await opened(runner, placed);
    expect(await read(there.lib, "lib.ts")).toBe("lib.ts\n");
    expect(await read(there.lib, "deep/deep.ts")).toBe("deep.ts\n");
    expect(await status(there.app)).toEqual([]);
    expect(await sh(there.lib, "rev-parse", "origin/main")).toBe(await sh(at.lib, "rev-parse", "origin/main"));
    // Nobody works in the runner's copy of the main line: nothing is checked out there.
    expect(await readdir(join(runner.workspaceRoot, "app/libs/lib"))).toEqual([]);
    expect(ofSubmodules()).toEqual(["fetch app//libs/lib", "fetch app//libs/lib//deep"]);
    await opened(runner, placed);
    expect(ofSubmodules()).toEqual([]);
});

test("a commit made in a submodule on a runner comes home before the branch that records it, and lands", async () => {
    await serveParent();
    const placed = await at.ensure("c1");
    const runner = await newRunner();
    const there = await opened(runner, placed);
    await write(there.lib, "deep/more.ts", "more\n");
    const deep = await commit(join(there.lib, "deep"), "deep work");
    await write(there.lib, "feature.ts", "feature\n");
    const made = await commit(there.lib, "feature");
    await write(there.app, "app.ts", "uses the feature\n");
    asked.length = 0;
    expect(await delivered(runner, placed)).toBeUndefined();
    expect(asked).toEqual(["push app//libs/lib", "push app//libs/lib//deep", "push app"]);
    // The parent's checkout of it stands there too, so its next turn may run here.
    expect(await sh(placed.app, "rev-parse", "HEAD:libs/lib")).toBe(made);
    expect(await sh(placed.lib, "rev-parse", "HEAD")).toBe(made);
    expect(await read(placed.lib, "deep/more.ts")).toBe("more\n");
    expect(await status(placed.app)).toEqual([]);
    // Said once.
    asked.length = 0;
    expect(await delivered(runner, placed)).toBeUndefined();
    expect(asked).toEqual([]);

    expect(await landAgent(at.worktrees, isolatedAgent(placed.repos, { id: "c1" }), "check")).toMatchObject({ landed: true });
    expect(await sh(at.lib, "rev-parse", "HEAD")).toBe(made);
    expect(await sh(join(at.lib, "deep"), "rev-parse", "HEAD")).toBe(deep);
    // Another runner, which never saw it made, has it from the parent.
    await commit(at.app, "landed");
    const second = await at.ensure("c2");
    const other = await newRunner();
    await syncFromParent(other, identity, { ...(await syncOf("pull", second)), conversationId: "c2", branch: second.branch }, () => undefined);
    const { cwd } = await other.worktrees.ensure("c2", second.repos);
    expect(await read(cwd, "app/libs/lib/deep/more.ts")).toBe("more\n");
});

test("a submodule added on a runner, and one removed there, are the parent's to land", async () => {
    await serveParent();
    const placed = await at.ensure("c1");
    const runner = await newRunner();
    const there = await opened(runner, placed);
    const servers = join(at.base, "servers");
    await repository(join(servers, "new"), "new.ts");
    await addAsTurn(there.app, join(servers, "new"), "libs/new");
    await rm(servers, { recursive: true });
    await sh(there.app, "rm", "-q", "libs/lib");
    expect(await delivered(runner, placed)).toBeUndefined();
    expect(await read(placed.app, "libs/new/new.ts")).toBe("new.ts\n");
    expect(await readdir(join(placed.app, "libs"))).toEqual(["new"]);
    expect(await landAgent(at.worktrees, isolatedAgent(placed.repos, { id: "c1" }), "check")).toMatchObject({ landed: true });
    expect(await read(at.app, "libs/new/new.ts")).toBe("new.ts\n");
    expect(await readdir(join(at.app, "libs"))).toEqual(["new"]);
    await commit(at.app, "landed");
    expect(await status(at.app)).toEqual([]);
    // Its next turn there goes on from it.
    const again = await opened(runner, placed);
    expect(await status(again.app)).toEqual([]);
    expect(await readdir(join(again.app, "libs"))).toEqual(["new"]);
});

// 2026-12-30: an edit nobody had committed stayed on the machine it was made on, and the conversation went on without it.
test("open edits in a submodule go with the conversation, there and back, and are open edits where they arrive", async () => {
    await serveParent();
    await write(at.lib, ".gitignore", "built\n");
    await commit(at.lib, "ignores");
    await commit(at.app, "ignores");
    const placed = await at.ensure("c1");
    const runner = await newRunner();
    await write(placed.lib, "lib.ts", "edited here\n");
    await write(placed.lib, "note.ts", "only for a while\n");
    await write(placed.lib, "deep/deep.ts", "deep, edited here\n");
    await write(placed.lib, "built", "here\n");
    const there = await opened(runner, placed);
    const edited = ["M deep", "M lib.ts", "?? note.ts"];
    expect(await status(there.lib)).toEqual(edited);
    expect(await read(there.lib, "lib.ts")).toBe("edited here\n");
    expect(await read(there.lib, "deep/deep.ts")).toBe("deep, edited here\n");
    // Nothing done there: nothing to send, and nothing to fetch a second time.
    asked.length = 0;
    expect(await delivered(runner, placed)).toBeUndefined();
    await opened(runner, placed);
    expect(ofSubmodules()).toEqual([]);

    await write(there.lib, "lib.ts", "edited there\n");
    await rm(join(there.lib, "note.ts"));
    await sh(there.lib, "add", "lib.ts");
    expect(await delivered(runner, placed)).toBeUndefined();
    expect(ofSubmodules()).toEqual(["push app//libs/lib"]);
    expect(await status(placed.lib)).toEqual(["M deep", "M lib.ts"]);
    expect(await read(placed.lib, "lib.ts")).toBe("edited there\n");
    expect(await read(placed.lib, "built")).toBe("here\n");
    // Nobody committed them, so the branch has nothing of them.
    expect(await sh(placed.app, "rev-parse", "HEAD")).toBe(await sh(at.app, "rev-parse", "HEAD"));
    expect(await sh(placed.lib, "rev-parse", "HEAD")).toBe(await sh(at.lib, "rev-parse", "HEAD"));

    // A turn here takes them back and commits something else; the runner's copy follows.
    await sh(placed.lib, "checkout", "-q", "--", "lib.ts");
    await write(placed.lib, "kept.ts", "kept\n");
    await sh(placed.lib, "add", "kept.ts");
    await sh(placed.lib, "commit", "-q", "-m", "kept");
    await commitWorktreeRemainder("app", placed.app, "kept", at.work);
    const again = await opened(runner, placed);
    expect(await status(again.lib)).toEqual(["M deep"]);
    expect(await sh(again.lib, "rev-parse", "HEAD")).toBe(await sh(placed.lib, "rev-parse", "HEAD"));
    expect(await status(again.app)).toEqual(["M libs/lib"]);
});

test("open edits the other machine was never told of are kept when newer ones arrive", async () => {
    await serveParent();
    const placed = await at.ensure("c1");
    const runner = await newRunner();
    const there = await opened(runner, placed);
    await write(there.lib, "lib.ts", "edited there\n");
    await write(placed.lib, "lib.ts", "edited here meanwhile\n");
    expect(await delivered(runner, placed)).toBeUndefined();
    expect(await read(placed.lib, "lib.ts")).toBe("edited there\n");
    const kept = (await sh(at.lib, "for-each-ref", "--format=%(refname)", "refs/intentic/submodule/c1/")).split("\n");
    expect(await Promise.all(kept.map((ref) => sh(at.lib, "show", `${ref}:lib.ts`)))).toEqual(expect.arrayContaining(["edited here meanwhile"]));
});

test("one the parent never fetched is as empty on the runner, and nothing is asked for it", async () => {
    await serveParent({ withSubmodules: false });
    const placed = await at.ensure("c1");
    const there = await opened(await newRunner(), placed);
    expect(await readdir(there.lib)).toEqual([]);
    expect(await status(there.app)).toEqual([]);
    expect(ofSubmodules()).toEqual([]);
});

test("the door gives a submodule by its name, and nothing by one that leads elsewhere", async () => {
    await serveParent();
    const refs = (repo: string, service = "git-upload-pack"): Promise<number> =>
        fetch(`${identity.parentUrl}/system/runners/git/${encodeURIComponent(repo)}/info/refs?service=${service}`, { headers: { authorization: `Bearer ${TOKEN}` } }).then(async (answer) => {
            await answer.body?.cancel();
            return answer.status;
        });
    expect(await refs("app//libs/lib")).toBe(200);
    expect(await refs("app//libs/lib//deep")).toBe(200);
    for (const name of ["app//libs/none", "app//../../gits/root", "app//libs", "app//libs/lib//..", "app//"]) {
        expect([name, await refs(name)]).toEqual([name, 404]);
    }
    // A push may be the first word of one, but never makes one around or inside another.
    expect(await refs("app//libs", "git-receive-pack")).toBe(404);
    expect(await refs("app//libs/lib/hooks", "git-receive-pack")).toBe(404);
    expect(await refs("app//libs/later", "git-receive-pack")).toBe(200);
});
