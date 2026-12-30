import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookEvent, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { pathExists } from "@intentic/base/fs";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { RoutedAgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { WorkspaceEvent } from "@intentic/sandbox-contract/schemas/automations";
import { beginTurn } from "../../../conversations/actor/conversation-actors.testing.js";
import { reposOf } from "../../../conversations/registry/agents-store.js";
import { claimedIsolation, type LazyWorkspace, lazyWorkspace, NESTED, sh } from "../../../conversations/worktrees/siblings/lazy-workspace.testing.js";
import { siblingRepoHooks } from "../../../conversations/worktrees/siblings/sibling-hooks.js";
import { testConfig } from "../../../env.config.testing.js";
import { recordingTurnStores, services } from "../../../harness/route-services.testing.js";
import type { TurnCheckpoint } from "../../../store/journals/turn-checkpoints.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import { ensureComposedWorktree } from "../../context/conversation-context.js";
import { giveCheckouts } from "./sibling-checkouts.js";
import { placedTurn } from "./turn-placement.js";
import { type WorktreeRun, worktreePlacement } from "./worktree-placement.js";

// Whole turns over a workspace of six repositories and real git, composed for what they name: the checkouts they open
// on, the ones they are given as they write, and where that work ends up. The namespace is claimed, not built, so what
// stands in for a write is one into the checkout the hook made (live-views.integration.test.ts has the kernel's half).

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const sandbox = async () => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-lazy-turn-"));
    tempDirs.push(dir);
    const space: LazyWorkspace = await lazyWorkspace(dir);
    const checkpoints = new Map<string, Map<number, TurnCheckpoint>>();
    const of = (id: string): Map<number, TurnCheckpoint> => checkpoints.get(id) ?? checkpoints.set(id, new Map()).get(id) ?? new Map();
    const deps = services({
        ...recordingTurnStores().overrides,
        agentWorktrees: space.worktrees,
        workspace: workspacePaths(space.work),
        turnIsolation: claimedIsolation(space.work, space.historyRoot),
        config: { ...testConfig, historyRoot: space.historyRoot },
        turnCheckpoints: {
            record: async (id, index, checkpoint) => void of(id).set(index, checkpoint),
            of: async (id, index) => of(id).get(index),
            all: async (id) => of(id),
            truncate: async () => {},
        },
    });
    const settled: WorkspaceEvent[] = [];
    deps.events.subscribe("workspace", (event) => void settled.push(event));

    const turn = async (id: string, prompt: string, body: (run: WorktreeRun) => Promise<void>, more: Partial<RoutedAgentTurn> & { index?: number; by?: string; namespaced?: boolean; checkoutPaths?: readonly string[] } = {}): Promise<AgentEvent[]> => {
        const { index = 0, by, namespaced = true, checkoutPaths, ...fields } = more;
        const input: RoutedAgentTurn = { prompt, conversationId: id, agent: "claude", harness: "native", isolated: true, autoLand: true, ...fields };
        await beginTurn(
            deps.conversations,
            { conversationId: id, isolated: true, prompt, profile: { agent: input.agent, harness: input.harness }, ...(by === undefined ? {} : { startedBy: `agent:${by}` }), ...(checkoutPaths === undefined ? {} : { checkoutPaths }) },
            1,
        );
        const placement = worktreePlacement(
            deps,
            { input, conversationId: id, snapshot: { conversationId: id, index }, signal: undefined },
            {
                compose: (base, targets) => ensureComposedWorktree(deps, input, id, base, namespaced, { fromParent: true, targets }),
                versionMain: async () => [],
                run: (run) =>
                    (async function* (): AsyncGenerator<AgentEvent> {
                        await body(run);
                        yield { kind: "done" };
                    })(),
                settleLanding: () => {},
                resolveConflict: () => {},
            },
        );
        const frames: AgentEvent[] = [];
        for await (const frame of placedTurn(deps.conversations, id, placement)) {
            frames.push(frame);
        }
        return frames;
    };
    // The agent's Write tool in a turn: its hooks first, then the file where the turn's view would put it.
    const write = async (run: WorktreeRun, path: string, content: string): Promise<unknown> => {
        const plan = await deps.turnIsolation.planFor(run.cwd, undefined);
        const hooks = siblingRepoHooks({ plan, anchor: { pid: 1, cwd: plan.root, plan, dispose: () => {} } });
        const input = { hook_event_name: "PreToolUse" satisfies HookEvent, tool_name: "Write", tool_input: { file_path: join(plan.root, path), content }, tool_use_id: "t", cwd: plan.root } as unknown as HookInput;
        const answer = await hooks.PreToolUse?.[0]?.hooks[0]?.(input, "t", { signal: new AbortController().signal });
        if (answer === undefined || !("hookSpecificOutput" in answer)) {
            await writeFile(join(run.cwd, path), content);
        }
        return answer;
    };
    const reposIn = (id: string): string[] => {
        const entry = deps.agents.entry(id);
        return entry === undefined ? [] : reposOf(entry).map(({ repo }) => repo);
    };
    return { ...space, deps, checkpoints: of, settled, turn, write, reposIn };
};

test("a turn opens on what its message names, is given what it writes in, and lands both", async () => {
    const { work, turn, write, reposIn, worktreeOps, checkpoints, settled, deps } = await sandbox();
    await turn("c1", "look at alpha/file.txt", async (run) => {
        expect(worktreeOps()).toEqual(["add alpha", "add root"]);
        expect(await pathExists(join(run.cwd, "beta"))).toBe(false);
    });
    expect(reposIn("c1")).toEqual(["root", "alpha"]);

    const head = await sh(join(work, "beta"), "rev-parse", "HEAD");
    await turn(
        "c1",
        "now carry on",
        async (run) => {
            expect(worktreeOps()).toEqual([]);
            await write(run, "alpha/file.txt", "alpha, changed\n");
            await write(run, "beta/file.txt", "beta, changed\n");
            await write(run, "beta/new.txt", "and more\n");
            expect(worktreeOps()).toEqual(["add beta"]);
            // Main is as it was until the turn lands.
            expect(await readFile(join(work, "beta", "file.txt"), "utf8")).toBe("beta v1\n");
        },
        { index: 1 },
    );

    expect(reposIn("c1")).toEqual(["root", "alpha", "beta"]);
    expect(await readFile(join(work, "alpha", "file.txt"), "utf8")).toBe("alpha, changed\n");
    expect(await readFile(join(work, "beta", "file.txt"), "utf8")).toBe("beta, changed\n");
    expect(await readFile(join(work, "beta", "new.txt"), "utf8")).toBe("and more\n");
    const entry = deps.agents.entry("c1");
    expect((entry === undefined ? [] : reposOf(entry)).filter(({ landedAt }) => landedAt !== undefined).map(({ repo }) => repo)).toEqual(["alpha", "beta"]);
    const ended = settled.findLast((event) => event.event === "turn.settled");
    expect(ended?.event === "turn.settled" ? ended.repos.map(({ repo, from }) => (repo === "beta" ? from : repo)) : undefined).toEqual(["root", "alpha", head]);
    // A rewind to either message puts beta back to where it joined.
    for (const index of [0, 1]) {
        const checkpoint = checkpoints("c1").get(index);
        expect(checkpoint?.kind === "worktree" ? checkpoint.repos.find(({ repo }) => repo === "beta") : undefined).toEqual({ repo: "beta", base: head });
    }
});

test("a turn that names nothing opens where work here lands, and on everything while nothing has", async () => {
    const { turn, write, reposIn } = await sandbox();
    await turn("first", "tidy up", async (run) => void (await write(run, "gamma/file.txt", "gamma, changed\n")));
    expect(reposIn("first")).toEqual(["root", ...NESTED]);
    await turn("second", "tidy up more", async () => {});
    expect(reposIn("second")).toEqual(["root", "gamma"]);
});

test("a child's write into a repository its parent only read is cut from and lands in the parent's checkout, never main", async () => {
    const { work, turn, write, reposIn, worktrees, deps } = await sandbox();
    const asked: unknown[] = [];
    await turn(
        "parent",
        "work in alpha",
        async (parent) => {
            await write(parent, "alpha/file.txt", "alpha, the parent's\n");
            await turn(
                "child",
                "help with alpha and gamma",
                async (run) => {
                    // Gamma is named, but the parent carries none of it yet: read, until the child writes there.
                    expect(reposIn("child")).toEqual(["root", "alpha"]);
                    expect(await readFile(join(run.cwd, "alpha", "file.txt"), "utf8")).toBe("alpha, the parent's\n");
                    asked.push(await write(run, "gamma/file.txt", "gamma, the child's\n"));
                    expect(reposIn("parent")).toEqual(["root", "alpha", "gamma"]);
                    expect(await sh(join(run.cwd, "gamma"), "rev-parse", "HEAD")).toBe(await sh(worktrees.worktreeDir("parent", "gamma"), "rev-parse", "HEAD"));
                },
                { by: "parent" },
            );
            expect(await readFile(join(parent.cwd, "gamma", "file.txt"), "utf8")).toBe("gamma, the child's\n");
            expect(await readFile(join(work, "gamma", "file.txt"), "utf8")).toBe("gamma v1\n");
        },
        { autoLand: false },
    );
    expect(asked).toEqual([{}]);
    expect(reposIn("child")).toEqual(["root", "alpha", "gamma"]);
    const child = deps.agents.entry("child");
    expect(child?.placement.kind === "worktree" ? child.placement.parent : undefined).toBe("parent");
    // The parent holds its own work back, gamma's with it.
    expect(await readFile(join(work, "gamma", "file.txt"), "utf8")).toBe("gamma v1\n");
});

test("a child whose view cannot open repositories as it goes has its parent given all of them first", async () => {
    const { turn, reposIn } = await sandbox();
    await turn(
        "parent",
        "work in alpha",
        async () => {
            expect(reposIn("parent")).toEqual(["root", "alpha"]);
            await turn("codex", "help", async () => {}, { by: "parent", agent: "codex", namespaced: false });
        },
        { autoLand: false },
    );
    expect(reposIn("parent").toSorted()).toEqual(["root", ...NESTED].toSorted());
    expect(reposIn("codex").toSorted()).toEqual(["root", ...NESTED].toSorted());
});

// 2026-12-30: 83 workers that only answered a question were each checked out in all twelve repositories, their parent first.
test.each([
    ["codex", false],
    ["claude", true],
] as const)("a child on %s that only answers is checked out in no repository but the root's top level, and costs its parent none", async (agent, namespaced) => {
    const { turn, write, reposIn, worktrees, worktreeOps } = await sandbox();
    await turn(
        "parent",
        "work in alpha",
        async (parent) => {
            await write(parent, "alpha/file.txt", "alpha, the parent's\n");
            const alpha = await sh(worktrees.worktreeDir("parent", "alpha"), "rev-parse", "HEAD");
            worktreeOps();
            await turn(
                "answers",
                "which of alpha and beta is the better name?",
                async (run) => {
                    expect(worktreeOps()).toEqual(["add root"]);
                    expect((await readdir(run.cwd)).filter((name) => !name.startsWith("."))).toEqual(["notes.md"]);
                    await writeFile(join(run.cwd, "answer.md"), "alpha\n");
                },
                { by: "parent", agent, namespaced, checkoutPaths: [] },
            );
            // What it writes all the same comes back to its parent, whose other repositories were left alone.
            expect(await readFile(join(parent.cwd, "answer.md"), "utf8")).toBe("alpha\n");
            expect(await sh(worktrees.worktreeDir("parent", "alpha"), "rev-parse", "HEAD")).toBe(alpha);
        },
        { autoLand: false },
    );
    expect(reposIn("answers")).toEqual(["root"]);
    expect(reposIn("parent")).toEqual(["root", "alpha"]);
});

test("a child asked for some folders has its parent given only the repositories they reach", async () => {
    const { turn, reposIn } = await sandbox();
    await turn("parent", "work in alpha", async () => void (await turn("codex", "help", async () => {}, { by: "parent", agent: "codex", namespaced: false, checkoutPaths: ["beta"] })), { autoLand: false });
    expect(reposIn("parent")).toEqual(["root", "alpha", "beta"]);
    expect(reposIn("codex")).toEqual(["root", "beta"]);
});

test("a repository a conversation does not read as a sibling is refused, with nothing made", async () => {
    const { turn, reposIn, deps, worktreeOps } = await sandbox();
    await turn("c1", "work in alpha", async () => {
        worktreeOps();
        await expect(giveCheckouts(deps, "c1", ["alpha", "beta", "elsewhere"])).rejects.toThrow("conversation c1 cannot carry elsewhere");
        await giveCheckouts(deps, "c1", ["root", "alpha"]);
        expect(worktreeOps()).toEqual([]);
    });
    await expect(giveCheckouts(deps, "nobody", ["beta"])).rejects.toThrow("cannot carry");
    expect(reposIn("c1")).toEqual(["root", "alpha"]);
});
