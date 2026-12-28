import { conversationEntry, isolatedAgent } from "../../conversations/registry/agents-store.testing.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { steerCapturesSettled } from "../../sessions/steer-captures.js";
import { checkpointSteeredMessage } from "./steer-checkpoints.js";

// Pins that a steered message's position is fixed when the turn accepts it, before its snapshot resolves, and that its
// captures run one after another, so a state is always filed under the index of the message that took it.

const logger = { warn: jest.fn() } as never;

// A history whose captures are named in call order (snap-1, snap-2, ...). A capture named in `held` resolves only
// once the test releases it, so the test, not a timer race a loaded runner can lose, decides which one finishes first.
const history = (held: readonly string[] = []) => {
    const gates = new Map(held.map((id) => [id, Promise.withResolvers<void>()]));
    const finished: string[] = [];
    let next = 0;
    return {
        release: (id: string) => gates.get(id)?.resolve(),
        // The captures in the order they resolved.
        finished,
        history: {
            snapshot: async () => {
                const id = `snap-${++next}`;
                await gates.get(id)?.promise;
                finished.push(id);
                return id;
            },
            list: async () => [],
        } as never,
    };
};

// Each test's boxes live in its own fleet's actors, taken back the way the settle takes them.
const services = (agents: unknown, extra: Record<string, unknown> = {}) => {
    const { conversations } = memoryFleet();
    return { agents, conversations, agentWorktrees: { worktreeDir: () => "/w" }, logger, ...extra } as never;
};
const taken = (deps: { readonly conversations: ReturnType<typeof memoryFleet>["conversations"] }, conversationId: string) =>
    deps.conversations.send(conversationId, { kind: "steers-taken" }).reply;

// A main-tree conversation: no branch, so its before-state is a workspace checkpoint.
const mainTree = { agents: { entry: () => conversationEntry() } };

test("a second capture waits for the first, and each files its state under the box its message took", async () => {
    const captures = history(["snap-1"]);
    const deps = services(mainTree.agents, { history: captures.history });

    const first = checkpointSteeredMessage(deps, "c1");
    const second = checkpointSteeredMessage(deps, "c1");
    // Both boxes are taken in the callers' own breath, before either capture has run.
    await Promise.resolve();
    expect(captures.finished).toEqual([]);
    captures.release("snap-1");
    await Promise.all([first, second]);

    expect(captures.finished).toEqual(["snap-1", "snap-2"]);
    expect(taken(deps, "c1")).toEqual([
        { kind: "tree", snapshot: "snap-1" },
        { kind: "tree", snapshot: "snap-2" },
    ]);
    // Emptied, so nothing carries into the next turn and is filed under one of its rows.
    expect(taken(deps, "c1")).toEqual([]);
});

// The steer's answer no longer waits for its capture, so the turn's settle does: a box taken before its capture filed
// it would cost the message its rewind point.
test("says when every capture started for a conversation has filed its box", async () => {
    const captures = history(["snap-1"]);
    const deps = services(mainTree.agents, { history: captures.history });

    void checkpointSteeredMessage(deps, "c1");
    let settled = false;
    const waited = steerCapturesSettled("c1").then(() => {
        settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    // Another conversation's captures are nothing to wait for.
    await steerCapturesSettled("c9");

    captures.release("snap-1");
    await waited;
    expect(taken(deps, "c1")).toEqual([{ kind: "tree", snapshot: "snap-1" }]);
});

// Skipping a box would shift every later message's index in the turn; an empty box, not no box, keeps positions
// aligned.
test("a conversation whose state is elsewhere leaves an empty box rather than no box", async () => {
    const entries = [isolatedAgent([], { placement: { kind: "worktree", branch: "agent/c1", repos: [], runner: "mac-1" } }), conversationEntry()];
    let at = 0;
    const deps = services({ entry: () => entries[at++] }, { history: history().history });

    await checkpointSteeredMessage(deps, "c1");
    await checkpointSteeredMessage(deps, "c1");

    expect(taken(deps, "c1")).toEqual([undefined, { kind: "tree", snapshot: "snap-1" }]);
});

test("a steered message on a runner is bookmarked by the runner's own capture", async () => {
    const checkpoint = { kind: "worktree" as const, repos: [{ repo: "root", base: "a".repeat(40) }] };
    const deps = services(
        { entry: () => isolatedAgent([], { placement: { kind: "worktree", branch: "agent/c1", repos: [], runner: "mac-1" } }) },
        { runnerHub: { client: () => ({ checkpoint: async () => ({ checkpoint }) }) } },
    );
    await checkpointSteeredMessage(deps, "c1");
    expect(taken(deps, "c1")).toEqual([checkpoint]);
});

// An unknown conversation has nothing to checkpoint against, and a failing capture isn't fatal: both just mean no bookmark.
test("an unknown conversation and a failing capture both come back empty rather than throwing", async () => {
    const unknown = services({ entry: () => undefined }, { history: history().history });
    await checkpointSteeredMessage(unknown, "c2");
    expect(taken(unknown, "c2")).toEqual([undefined]);

    const broken = services(mainTree.agents, {
        history: {
            snapshot: async () => {
                throw new Error("history is down");
            },
            list: async () => [],
        },
    });
    await checkpointSteeredMessage(broken, "c3");
    expect(taken(broken, "c3")).toEqual([undefined]);
});
