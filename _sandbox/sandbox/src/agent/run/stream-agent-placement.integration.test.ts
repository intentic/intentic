import { RUNNER_CAPABILITIES } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type Rule, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { WorkspaceEvent } from "@intentic/sandbox-contract/schemas/automations";
import { unstubbed } from "@intentic/testing";
import * as versionLanded from "../../conversations/land/version-landed.js";
import type { Services } from "../../composition.js";
import { collect } from "../../harness/route-client.testing.js";
import { gitOut, MAIN_TREE_OPENING_PREAMBLE, OWN_CHECKOUT_OPENING_PREAMBLE, realCheckout } from "../../harness/route-fakes.testing.js";
import { codexConnectedProxy, recordingTurnStores, services, withTranslator } from "../../harness/route-services.testing.js";
import { beginTurn } from "../../conversations/actor/conversation-actors.testing.js";
import type { DependencyLandOrigin } from "../../workspace/deps/dependency-origin.js";
import { depsSliceFake } from "../../workspace/deps/deps-slice.testing.js";
import { SteeringQueue } from "../checkpoints/agent-steering.js";
import type { AgentRequest } from "../providers/agent-request.js";
import type { ConversationTurn } from "../../seams/turn-starter.js";
import { streamAgent } from "./stream-agent.js";

// Pins where a conversation's turn runs and what happens after it: the runner, the main tree and the worktree, each
// with its own frames around the body, its land or its books, and the events a settled turn raises.

// The land's three hand-offs leave this process (a chore, the install a land owes, the drafted message), so each is
// recorded at the door instead: the chore's announcement off the bus and the install at the dependency coordinator
// (placedServices), the drafted message by its module.
const versioned = { ...versionLanded };
const emitted = [] as WorkspaceEvent[];
const reconciled = [] as DependencyLandOrigin[];
const drafted = [] as string[];
jest.doMock("../../conversations/land/version-landed.js", () => ({
    ...versioned,
    settleLandingInBackground: (_services: unknown, id: string) => void drafted.push(id),
}));

const tempDirs: string[] = [];
afterEach(async () => {
    emitted.length = 0;
    reconciled.length = 0;
    drafted.length = 0;
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

// A real checkout, removed after the test that made it.
const checkout = async (id: string): ReturnType<typeof realCheckout> => {
    const made = await realCheckout(id);
    tempDirs.push(made.root);
    return made;
};

// A placed turn's services with every write and timed span recorded.
const placedServices = (
    agent: (request: AgentRequest) => AsyncGenerator<AgentEvent>,
    extra: Parameters<typeof services>[0] = {},
    snapshot?: string,
): { readonly services: Services; readonly writes: ReturnType<typeof recordingTurnStores>["writes"] } => {
    const recorded = recordingTurnStores(snapshot === undefined ? {} : { snapshot });
    const dependencies: Services["dependencies"] = {
        ...depsSliceFake().dependencies,
        reconcileLand: async (origin) => {
            reconciled.push(origin);
            return { missing: 1, started: ["root"], deferred: false };
        },
    };
    // The project map off: a main-tree turn maps the real workspace root, whose contents differ on every machine.
    const sandboxSettings = { get: async () => SandboxSettingsSchema.parse({ workspaceMap: false }) };
    const placed = services({ ...recorded.overrides, git: { sync: async () => ({ status: "current" }) }, agent, dependencies, sandboxSettings, ...extra });
    // Heard beside composition's own reactions, whose chores match no automation here.
    placed.events.subscribe("workspace", (event) => void emitted.push(event));
    return { services: placed, writes: recorded.writes };
};

const scripted = (frames: readonly AgentEvent[]) =>
    async function* (): AsyncGenerator<AgentEvent> {
        yield* frames;
    };

// The agent's own edit, written where it works before it says anything.
const editing = (worktree: string, frames: readonly AgentEvent[]) =>
    async function* (): AsyncGenerator<AgentEvent> {
        await writeFile(join(worktree, "app.ts"), "line one\nthe agent's work\n");
        yield* frames;
    };

const lands = (writes: ReturnType<typeof recordingTurnStores>["writes"]): unknown[] => writes.spans.filter(({ name }) => name === "agent.land");

test.each([
    ["nobody paired", false, {}],
    // It would run a fenced conversation over the whole workspace.
    ["cannot keep a conversation to its areas", true, { areas: ["support/"] }],
])("a runner %s refuses the turn before the conversation exists", async (_why, enrolled, fence) => {
    const { services: s } = placedServices(scripted([{ kind: "delta", text: "ran" }, { kind: "done" }]), {
        runners: unstubbed<Services["runners"]>("runners", { enrolled: async () => enrolled }),
    });
    const frames = await collect(streamAgent(s, { prompt: "go", conversationId: "placed-refused", ...fence, placement: { kind: "runner", id: "r-1" } }, undefined));
    expect(frames).toMatchObject([{ kind: "error", own: true }, { kind: "done" }]);
    expect(s.agents.entry("placed-refused")).toBeUndefined();
});

// A turn turned away at its begin must not take the live turn's stop and steering, nor clear them as it unwinds.
test("a second turn refused as busy leaves the live turn stoppable and steerable", async () => {
    const { services: s } = placedServices(scripted([{ kind: "done" }]));
    const live = { conversationId: "placed-held", isolated: false, prompt: "first", profile: { agent: "claude", harness: "native" } } as const;
    expect(await beginTurn(s.conversations, live, Date.now())).toBe("begun");
    let stopped = false;
    s.conversations.registerTurn("placed-held", { abort: () => (stopped = true), steering: new SteeringQueue() });

    expect(await collect(streamAgent(s, { prompt: "second", conversationId: "placed-held" }, undefined))).toStrictEqual([
        { kind: "error", code: "agent-busy", message: expect.any(String), own: true },
        { kind: "done" },
    ]);
    expect(s.conversations.steer("placed-held", "go left instead")).toBe(true);
    expect(s.conversations.abort("placed-held")).toBe(true);
    expect(stopped).toBe(true);
});

// Only a person reopens an archived conversation: any other turn is turned away at its begin, runs nothing, and says why.
test("an archived conversation refuses a turn nobody sent, and stays archived", async () => {
    let ran = false;
    const { services: s } = placedServices(async function* (): AsyncGenerator<AgentEvent> {
        ran = true;
        yield { kind: "done" };
    });
    const turn = { conversationId: "placed-filed", isolated: false, prompt: "first", profile: { agent: "claude", harness: "native" } } as const;
    await beginTurn(s.conversations, turn, 1_000);
    await s.conversations.send("placed-filed", { kind: "settle" }, 2_000).settled;
    await s.agents.setArchived(["placed-filed"], 3_000);

    expect(await collect(streamAgent(s, { prompt: "picking this back up", conversationId: "placed-filed" }, undefined))).toStrictEqual([
        { kind: "error", message: expect.stringContaining("archived"), own: true },
        { kind: "done" },
    ]);
    expect(ran).toBe(false);
    expect(s.agents.entry("placed-filed")?.archivedAt).toBe(3_000);
});

test("a runner turn mirrors the branch, runs remotely, and settles its books even when the runner is gone", async () => {
    const { work, worktree, worktrees } = await checkout("placed-runner");
    const base = await gitOut(work, "rev-parse", "HEAD");
    // What the runner delivered last time, still in the mirror.
    await writeFile(join(worktree, "app.ts"), "line one\nthe runner's work\n");
    const { services: s, writes } = placedServices(scripted([{ kind: "done" }]), {
        agentWorktrees: worktrees,
        runners: unstubbed<Services["runners"]>("runners", { enrolled: async () => true }),
        runnerHub: unstubbed<Services["runnerHub"]>("runnerHub", { client: () => undefined }),
    });

    const frames = await collect(
        streamAgent(s, { prompt: "go", conversationId: "placed-runner", placement: { kind: "runner", id: "r-1" } }, undefined),
    );

    expect(frames).toStrictEqual([
        { kind: "worktree", branch: "agent/placed-runner", base: base.slice(0, 7), remote: "r-1" },
        { kind: "checkpoint", id: "worktree:0", index: 0 },
        { kind: "error", message: expect.stringContaining('"r-1" is offline') },
        { kind: "done" },
    ]);
    // Settled in `measure` though the turn failed: the mirror is what the runner delivered, whatever it said.
    expect(lands(writes)).toStrictEqual([{ name: "agent.land", attrs: { id: "placed-runner", mode: "measure", span: "outstanding" } }]);
    expect(s.agents.entry("placed-runner")).toMatchObject({
        placement: { kind: "worktree", branch: "agent/placed-runner", runner: "r-1" },
        ending: { kind: "failed", failure: expect.stringContaining('"r-1" is offline') },
    });
    expect(await gitOut(work, "status", "--porcelain")).toBe("");
    // No chore hears about a runner's turn.
    expect(emitted).toStrictEqual([]);
});

// Google's sign-in is the translator's here, which a runner reads from this sandbox (runners/sign-ins/). Before one could,
// the turn was refused there with "Connect your Google sign-in" while seventeen Google accounts stood untouched here
// (cart-r4pe, 2026-12-27); a runner still on such a build is sent none.
const OLDER = ["sync-keeps-work"];
const googleServices = (worktrees: Services["agentWorktrees"], ran: string[], capabilities: readonly string[] = OLDER): Services =>
    placedServices(scripted([{ kind: "done" }]), {
        agentWorktrees: worktrees,
        config: withTranslator,
        cliProxy: { ...codexConnectedProxy, accounts: async () => ({ codex: [], gemini: [{ name: "g.json", label: "g" }], grok: [], kimi: [] }) },
        async *geminiAgent () {
            ran.push("gemini");
            yield { kind: "delta", text: "done" };
            yield { kind: "done" };
        },
        runners: unstubbed<Services["runners"]>("runners", { enrolled: async () => true }),
        // Asleep now, but known by its last hello: a turn sent to it ends on that, and one that stays here never asks.
        runnerHub: unstubbed<Services["runnerHub"]>("runnerHub", {
            client: () => undefined,
            state: () => ({ online: false, announced: { version: "1", image: "dev", capabilities: [...capabilities] } }),
        }),
    }).services;

test("a new chat put on a runner goes there on any provider this sandbox is signed in to", async () => {
    const { worktrees } = await checkout("placed-lent");
    const ran: string[] = [];
    const s = googleServices(worktrees, ran, RUNNER_CAPABILITIES);
    const frames = await collect(
        streamAgent(s, { prompt: "go", conversationId: "placed-lent", agent: "gemini", placement: { kind: "runner", id: "omen" } }, undefined),
    );
    expect(ran).toEqual([]);
    expect(frames.filter((frame) => frame.kind === "agent_notice")).toEqual([]);
    expect(frames.find((frame) => frame.kind === "error")).toMatchObject({ message: expect.stringContaining('"omen" is offline') });
    expect(s.agents.entry("placed-lent")?.placement).toMatchObject({ kind: "worktree", runner: "omen" });
});

test("a new chat put on a runner whose build cannot use its sign-in runs here, in its own checkout, and says so", async () => {
    const { worktrees } = await checkout("placed-google");
    const ran: string[] = [];
    const s = googleServices(worktrees, ran);

    const frames = await collect(
        streamAgent(s, { prompt: "go", conversationId: "placed-google", agent: "gemini", placement: { kind: "runner", id: "omen" } }, undefined),
    );

    expect(ran).toEqual(["gemini"]);
    expect(frames.filter((frame) => frame.kind === "error")).toEqual([]);
    expect(frames.filter((frame) => frame.kind === "agent_notice")).toEqual([
        { kind: "agent_notice", level: "info", text: expect.stringMatching(/"omen" runs an older build.*Google sign-in.*runs here instead/) },
    ]);
    const placement = s.agents.entry("placed-google")?.placement;
    expect(placement).toMatchObject({ kind: "worktree", branch: "agent/placed-google" });
    expect(placement).not.toHaveProperty("runner");

    // Its window still names the runner it was put on: said once, not at every message.
    const again = await collect(
        streamAgent(s, { prompt: "go on", conversationId: "placed-google", agent: "gemini", placement: { kind: "runner", id: "omen" } }, undefined),
    );
    expect(ran).toEqual(["gemini", "gemini"]);
    expect(again.filter((frame) => frame.kind === "agent_notice" || frame.kind === "error")).toEqual([]);
});

test("a chat already on a runner whose build is too old for its new model goes on to the dispatch, which can update it", async () => {
    const { worktrees } = await checkout("placed-switched");
    const ran: string[] = [];
    const s = googleServices(worktrees, ran);
    const held = { conversationId: "placed-switched", isolated: true, runner: "omen", prompt: "first", profile: { agent: "claude", harness: "native" } } as const;
    await beginTurn(s.conversations, held, 1_000);
    await s.conversations.send("placed-switched", { kind: "settle" }, 2_000).settled;

    const frames = await collect(streamAgent(s, { prompt: "carry on", conversationId: "placed-switched", agent: "gemini" }, undefined));

    expect(ran).toEqual([]);
    expect(frames.find((frame) => frame.kind === "error")).toMatchObject({ message: expect.stringContaining('"omen" is offline') });
    expect(s.agents.entry("placed-switched")?.placement).toMatchObject({ runner: "omen" });
});

test("a chat already on a runner is told a program's own sign-in cannot run there, on a failure that offers the move", async () => {
    const { worktrees } = await checkout("placed-program");
    const ran: string[] = [];
    const s = googleServices(worktrees, ran, RUNNER_CAPABILITIES);
    const held = { conversationId: "placed-program", isolated: true, runner: "omen", prompt: "first", profile: { agent: "claude", harness: "native" } } as const;
    await beginTurn(s.conversations, held, 1_000);
    await s.conversations.send("placed-program", { kind: "settle" }, 2_000).settled;

    const frames = await collect(streamAgent(s, { prompt: "carry on", conversationId: "placed-program", agent: "kimi", harness: "vendor" }, undefined));

    expect(frames).toStrictEqual([
        { kind: "error", code: "runner-unfit", message: expect.stringMatching(/can't run on the runner "omen".*Move the chat here/), own: true },
        { kind: "done" },
    ]);
});

test("a main-tree turn checkpoints before it runs, snapshots after, and raises no land or settled event", async () => {
    const { services: s, writes } = placedServices(scripted([{ kind: "delta", text: "done" }, { kind: "done" }]), {}, "snap-1");

    const frames = await collect(streamAgent(s, { prompt: "tidy the readme", conversationId: "placed-main" }, undefined));

    expect(frames).toStrictEqual([
        MAIN_TREE_OPENING_PREAMBLE,
        { kind: "checkpoint", id: "snap-1", index: 0 },
        { kind: "delta", text: "done" },
        { kind: "done" },
    ]);
    expect(writes.checkpoints).toStrictEqual([{ conversationId: "placed-main", index: 0, checkpoint: { kind: "tree", snapshot: "snap-1" } }]);
    expect(writes.snapshots).toStrictEqual([{ trigger: "user" }, { trigger: "turn", label: "tidy the readme" }]);
    expect(s.agents.entry("placed-main")).toMatchObject({ ending: { kind: "idle" } });
    expect(s.agents.entry("placed-main")?.placement).toEqual({ kind: "main" });
    expect(emitted).toStrictEqual([]);
});

test("a runtime that throws is observed as the turn's failure, and the throw reaches the caller", async () => {
    const { services: s } = placedServices(async function* () {
        yield { kind: "delta", text: "starting" };
        throw new Error("the harness crashed");
    });

    const frames: AgentEvent[] = [];
    const run = (async () => {
        for await (const frame of streamAgent(s, { prompt: "go", conversationId: "placed-throws" }, undefined)) {
            frames.push(frame);
        }
    })();

    await expect(run).rejects.toThrow("the harness crashed");
    expect(frames).toStrictEqual([MAIN_TREE_OPENING_PREAMBLE, { kind: "delta", text: "starting" }]);
    expect(s.agents.entry("placed-throws")).toMatchObject({ ending: { kind: "failed" } });
});

test("a clean isolated turn rebases onto the main line, lands into the main tree, reconciles its install, and says so to every reader", async () => {
    const { work, worktree, worktrees } = await checkout("placed-lands");
    // The main line moved on after the branch was cut, so the turn starts by rebasing onto it.
    await writeFile(join(work, "other.ts"), "someone else's work\n");
    await gitOut(work, "add", "-A");
    await gitOut(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "meanwhile");
    const base = await gitOut(work, "rev-parse", "HEAD");
    const { services: s, writes } = placedServices(editing(worktree, [{ kind: "delta", text: "shipped" }, { kind: "done" }]), {
        agentWorktrees: worktrees,
    });

    const input: ConversationTurn = { prompt: "ship the parser", conversationId: "placed-lands", isolated: true, autoLand: true };
    const frames = await collect(streamAgent(s, input, undefined));

    expect(frames).toStrictEqual([
        { kind: "worktree", branch: "agent/placed-lands", base: base.slice(0, 7), unenforced: true, sync: { commits: 1, blocked: [], cause: "turn-open" } },
        { kind: "checkpoint", id: "worktree:0", index: 0 },
        OWN_CHECKOUT_OPENING_PREAMBLE,
        { kind: "delta", text: "shipped" },
        { kind: "done" },
        { kind: "landed", landed: true, deps: { missing: 1, started: ["root"], deferred: false } },
    ]);
    expect(await gitOut(work, "show", "HEAD:app.ts")).toBe("line one");
    expect(await gitOut(work, "diff")).toContain("+the agent's work");
    expect(lands(writes)).toStrictEqual([{ name: "agent.land", attrs: { id: "placed-lands", mode: "check", span: "outstanding" } }]);
    const repos = [{ repo: "root", from: base, dir: worktree }];
    expect(reconciled).toStrictEqual([{ kind: "land", agentId: "placed-lands", title: "Ship the parser", branch: "agent/placed-lands", repos }]);
    expect(drafted).toStrictEqual(["placed-lands"]);
    // The main tree moved: History gets a turn checkpoint, named after the conversation rather than its prompt; the
    // worktree turn itself never snapshots.
    expect(writes.snapshots).toStrictEqual([{ trigger: "turn", label: "Ship the parser" }]);
    expect(emitted).toStrictEqual([
        { event: "agent.landed", agentId: "placed-lands", title: "Ship the parser", branch: "agent/placed-lands", outcome: "landed", repos },
        { event: "turn.settled", agentId: "placed-lands", title: "Ship the parser", branch: "agent/placed-lands", outcome: "landed", repos },
    ]);
    expect(writes.activity.filter(({ type }) => type === "rule.held_work")).toStrictEqual([]);
});

test("a clean isolated turn with auto-land off is measured and held on its branch", async () => {
    const { work, worktree, worktrees } = await checkout("placed-held");
    const base = await gitOut(work, "rev-parse", "HEAD");
    const { services: s, writes } = placedServices(editing(worktree, [{ kind: "delta", text: "shipped" }, { kind: "done" }]), {
        agentWorktrees: worktrees,
    });

    const frames = await collect(streamAgent(s, { prompt: "ship it", conversationId: "placed-held", isolated: true, autoLand: false }, undefined));

    expect(frames.at(-1)).toStrictEqual({ kind: "landed", landed: false, held: true });
    expect(lands(writes)).toStrictEqual([{ name: "agent.land", attrs: { id: "placed-held", mode: "measure", span: "outstanding" } }]);
    expect(await gitOut(work, "status", "--porcelain")).toBe("");
    expect(reconciled).toStrictEqual([]);
    expect(drafted).toStrictEqual([]);
    expect(emitted).toStrictEqual([
        {
            event: "turn.settled",
            agentId: "placed-held",
            title: "Ship it",
            branch: "agent/placed-held",
            outcome: "ready",
            repos: [{ repo: "root", from: base, dir: worktree }],
        },
    ]);
});

test("a rule that holds work narrowed by path is read against the turn's own changes, stamped, and reported", async () => {
    const { worktree, worktrees } = await checkout("placed-rule");
    const hold: Rule = {
        id: "hold-app",
        label: "Hold the app",
        moment: "agent.finished",
        when: { paths: ["app.ts"] },
        action: { kind: "verdict", verdict: "hold" },
        enabled: true,
    };
    const { services: s, writes } = placedServices(editing(worktree, [{ kind: "delta", text: "shipped" }, { kind: "done" }]), {
        agentWorktrees: worktrees,
        sandboxSettings: { get: async () => SandboxSettingsSchema.parse({ rules: [hold] }) },
    });

    const frames = await collect(streamAgent(s, { prompt: "ship it", conversationId: "placed-rule", isolated: true }, undefined));

    expect(frames.at(-1)).toStrictEqual({ kind: "landed", landed: false, held: true });
    expect(writes.ruleFirings).toStrictEqual([{ rule: "hold-app", at: expect.any(Number) }]);
    expect(writes.activity.filter(({ type }) => type === "rule.held_work")).toHaveLength(1);
    expect(emitted.map(({ event, outcome }) => ({ event, outcome }))).toStrictEqual([{ event: "turn.settled", outcome: "ready" }]);
});

test("a failed isolated turn lands nothing, leaves its books alone, and settles as an error", async () => {
    const { work, worktree, worktrees } = await checkout("placed-fails");
    const { services: s, writes } = placedServices(
        editing(worktree, [{ kind: "error", code: "context-window-too-small", message: "this model cannot hold the turn" }, { kind: "done" }]),
        { agentWorktrees: worktrees },
    );

    const frames = await collect(streamAgent(s, { prompt: "ship it", conversationId: "placed-fails", isolated: true, autoLand: true }, undefined));

    expect(frames.slice(2)).toStrictEqual([
        OWN_CHECKOUT_OPENING_PREAMBLE,
        { kind: "error", code: "context-window-too-small", message: "this model cannot hold the turn", account: "default" },
        { kind: "done" },
    ]);
    expect(lands(writes)).toStrictEqual([]);
    expect(await gitOut(work, "status", "--porcelain")).toBe("");
    expect(await gitOut(worktree, "status", "--porcelain")).toBe("M app.ts");
    expect(emitted.map(({ event, outcome }) => ({ event, outcome }))).toStrictEqual([{ event: "turn.settled", outcome: "error" }]);
    expect(s.agents.entry("placed-fails")).toMatchObject({ ending: { kind: "failed" } });
});

test("a stopped isolated turn lands nothing but settles its books on the branch", async () => {
    const { work, worktree, worktrees } = await checkout("placed-stopped");
    const controller = new AbortController();
    const { services: s, writes } = placedServices(
        async function* () {
            await writeFile(join(worktree, "app.ts"), "line one\nthe agent's work\n");
            yield { kind: "delta", text: "working" };
            controller.abort();
            yield { kind: "error", message: "aborted by the user" };
            yield { kind: "done" };
        },
        { agentWorktrees: worktrees },
    );

    const frames = await collect(
        streamAgent(s, { prompt: "ship it", conversationId: "placed-stopped", isolated: true, autoLand: true }, controller.signal),
    );

    expect(frames.slice(2)).toStrictEqual([OWN_CHECKOUT_OPENING_PREAMBLE, { kind: "delta", text: "working" }, { kind: "done" }]);
    expect(lands(writes)).toStrictEqual([{ name: "agent.land", attrs: { id: "placed-stopped", mode: "measure", span: "outstanding" } }]);
    expect(await gitOut(work, "status", "--porcelain")).toBe("");
    expect(await gitOut(work, "show", "--name-only", "--format=%s", "agent/placed-stopped")).toContain("app.ts");
    expect(emitted.map(({ event, outcome }) => ({ event, outcome }))).toStrictEqual([{ event: "turn.settled", outcome: "idle" }]);
});

test("a card settling mid-turn rebases the branch again, restates where it stands, and moves the span with it", async () => {
    const { work, worktree, worktrees } = await checkout("placed-resync");
    const base = await gitOut(work, "rev-parse", "HEAD");
    let moved = "";
    const { services: s } = placedServices(
        async function* (request) {
            yield { kind: "delta", text: "asked" };
            // The main line moves while the card is parked; the answer is what resyncs.
            await writeFile(join(work, "other.ts"), "someone else's work\n");
            await gitOut(work, "add", "-A");
            await gitOut(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "meanwhile");
            moved = await gitOut(work, "rev-parse", "HEAD");
            const restated = await request.hooks.resync?.();
            if (restated !== undefined) {
                yield restated;
            }
            // Nothing moved since: no frame at all.
            expect(await request.hooks.resync?.()).toBeUndefined();
            yield { kind: "done" };
        },
        { agentWorktrees: worktrees },
    );

    const frames = await collect(streamAgent(s, { prompt: "ship it", conversationId: "placed-resync", isolated: true, autoLand: false }, undefined));

    expect(frames).toStrictEqual([
        { kind: "worktree", branch: "agent/placed-resync", base: base.slice(0, 7), unenforced: true },
        { kind: "checkpoint", id: "worktree:0", index: 0 },
        OWN_CHECKOUT_OPENING_PREAMBLE,
        { kind: "delta", text: "asked" },
        { kind: "worktree", branch: "agent/placed-resync", base: moved.slice(0, 7), unenforced: true, sync: { commits: 1, blocked: [], cause: "answer" } },
        { kind: "done" },
    ]);
    expect(emitted).toStrictEqual([
        {
            event: "turn.settled",
            agentId: "placed-resync",
            title: "Ship it",
            branch: "agent/placed-resync",
            outcome: "idle",
            repos: [{ repo: "root", from: moved, dir: worktree }],
        },
    ]);
});
