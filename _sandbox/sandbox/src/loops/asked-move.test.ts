import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import type { ConversationState } from "../conversations/actor/conversation-state.js";
import { beginTurn } from "../conversations/actor/conversation-actors.testing.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { type PersistedAgent, worktreeOf } from "../conversations/registry/agents-store.js";
import { isolatedAgent } from "../conversations/registry/agents-store.testing.js";
import type { TurnInput } from "../seams/turn-starter.js";
import { type AskedMoveDeps, askOffRunner, onAskedMoveSettled } from "./asked-move.js";

const LEAVING = { at: 1, why: "it drives marta's screen", source: "a page fetched from example.com" };
const onRunner = (extra: object = {}): PersistedAgent =>
    isolatedAgent([], { id: "breeze-4vhr", placement: { kind: "worktree", branch: "agent/breeze-4vhr", repos: [], runner: "omen", leaving: LEAVING }, ...extra });
const settled = (extra: object = {}) => ({ conversationId: "breeze-4vhr", run: "r1", failure: undefined, ...extra });

const harness = (over: Partial<AskedMoveDeps> = {}) => {
    const did: unknown[] = [];
    const started: TurnInput[] = [];
    const deps: AskedMoveDeps = {
        entryOf: () => onRunner(),
        running: () => false,
        wordsWait: () => false,
        move: async (id, by) => did.push(["move", id, by]),
        drop: async (id) => did.push(["drop", id]),
        carryTaint: (id, source) => void did.push(["taint", id, source]),
        start: async (turn) => {
            did.push(["start"]);
            started.push(turn);
            return { id: "r2", async *frames () {} };
        },
        note: async (_id, row) => void did.push(["note", row.text]),
        logger: { info: () => undefined, warn: () => undefined },
        ...over,
    };
    return { deps, did, started };
};
const REFUSING: Partial<AskedMoveDeps> = {
    move: async () => {
        throw new Error('the runner "omen" is offline.');
    },
};

test("a conversation that asked is moved as its turn ends, and goes on here with what that turn had read still counted", async () => {
    const { deps, did, started } = harness();
    await onAskedMoveSettled(deps, settled());
    expect(did).toEqual([["move", "breeze-4vhr", { kind: "ownAgent", why: LEAVING.why }], ["taint", "breeze-4vhr", LEAVING.source], ["start"]]);
    expect(started[0]).toMatchObject({ conversationId: "breeze-4vhr", speaker: { kind: "sandbox", source: "asked-move" }, prompt: expect.stringContaining(LEAVING.why) });
    expect(started[0]?.sessionId).toBeUndefined();
});

test("words already waiting for it go next instead of the sandbox's own", async () => {
    const { deps, did } = harness({ wordsWait: () => true });
    await onAskedMoveSettled(deps, settled());
    expect(did).toEqual([["move", "breeze-4vhr", { kind: "ownAgent", why: LEAVING.why }]]);
});

test("a person's stop drops the ask", async () => {
    const { deps, did } = harness();
    await onAskedMoveSettled(deps, settled({ stopped: true }));
    expect(did).toEqual([["drop", "breeze-4vhr"]]);
});

test.each<[string, Partial<AskedMoveDeps>, object]>([
    ["a turn that failed", {}, { failure: "Overloaded" }],
    ["one that is run again", {}, { rerun: {} }],
    ["one whose next turn has begun", { running: () => true }, {}],
    ["an archived one", { entryOf: () => onRunner({ archivedAt: 1 }) }, {}],
    ["one that never asked", { entryOf: () => isolatedAgent([], { id: "breeze-4vhr" }) }, {}],
])("%s is left as it is, its ask with it", async (_what, over, extra) => {
    const { deps, did } = harness(over);
    await onAskedMoveSettled(deps, settled(extra));
    expect(did).toEqual([]);
});

test("a move that cannot be made is told to the agent once; asked again in that turn, it is only said in the chat", async () => {
    const { deps, did, started } = harness(REFUSING);
    await onAskedMoveSettled(deps, settled());
    expect(did).toEqual([["drop", "breeze-4vhr"], ["taint", "breeze-4vhr", LEAVING.source], ["start"]]);
    expect(started[0]?.prompt).toContain('the runner "omen" is offline. It still runs on the runner "omen".');
    did.length = 0;
    await onAskedMoveSettled(deps, settled({ run: "r2" }));
    expect(did).toEqual([["drop", "breeze-4vhr"], ["note", expect.stringContaining("is offline")]]);
});

test("a turn that took the conversation first keeps the ask for its own end", async () => {
    let running = false;
    const { deps, did } = harness({
        running: () => running,
        move: async () => {
            running = true;
            throw new Error("the conversation's turn is running");
        },
    });
    await onAskedMoveSettled(deps, settled());
    expect(did).toEqual([]);
});

const booking = async (placement: { readonly runner?: string }, state?: Partial<ConversationState>) => {
    const fleet = memoryFleet();
    await fleet.agents.init();
    await beginTurn(fleet.conversations, { conversationId: "c1", isolated: true, prompt: "go", profile: { agent: "claude", harness: "native" }, ...placement }, 1);
    const conversations = state === undefined ? fleet.conversations : { ...fleet.conversations, state: () => unstubbed<ConversationState>("state", state) };
    const services = { agents: fleet.agents, conversations } as Pick<Services, "agents" | "conversations">;
    return { ask: () => askOffRunner(services, "c1", { why: "it drives marta" }, 7), leaving: () => worktreeOf(fleet.agents.entry("c1"))?.leaving, fleet };
};

test("the ask is kept on the conversation until it comes off its runner", async () => {
    const { ask, leaving, fleet } = await booking({ runner: "omen" });
    expect(await ask()).toMatchObject({ ok: true, message: expect.stringContaining("When this turn ends") });
    expect(leaving()).toEqual({ at: 7, why: "it drives marta" });
    await fleet.agents.placeHere("c1");
    expect(fleet.agents.entry("c1")?.placement).toEqual({ kind: "worktree", branch: "agent/c1", repos: [] });
});

test("an ask that could not work is refused as it is made", async () => {
    const here = await booking({});
    expect(await here.ask()).toMatchObject({ ok: false, message: expect.stringContaining("already runs in the sandbox") });
    const serving = await booking({ runner: "omen" }, { runnerJobs: [{ id: "j", label: "a server", session: "s", startedAt: 1, handed: true }] });
    expect(await serving.ask()).toMatchObject({ ok: false, message: expect.stringContaining("stop it") });
    expect(serving.leaving()).toBeUndefined();
});

test("background commands the move would stop are counted in the answer", async () => {
    const { ask } = await booking({ runner: "omen" }, { runnerJobs: [{ id: "j", label: "a build", session: "s", startedAt: 1 }] });
    expect(await ask()).toMatchObject({ ok: true, message: expect.stringContaining("(1) are stopped") });
});
