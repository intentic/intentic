import type { PersistedAgent } from "../conversations/registry/agents-store.js";
import { isolatedAgent } from "../conversations/registry/agents-store.testing.js";
import type { TurnInput } from "../seams/turn-starter.js";
import { type MovePress, type MovePressDeps, pressMoveHere } from "./pressed-move.js";

const onRunner = (extra: Partial<PersistedAgent> = {}): PersistedAgent => ({
    ...isolatedAgent([], { id: "breeze-4vhr", placement: { kind: "worktree", branch: "agent/breeze-4vhr", repos: [], runner: "omen" } }),
    ending: { kind: "failed", failure: "an older build", code: "runner-unfit" },
    ...extra,
});
const PERSON: MovePress = { pressed: undefined, person: { name: "Ada" }, starter: { actor: "ada@corp.com" } };

const harness = (over: Partial<MovePressDeps> = {}) => {
    const moves: unknown[] = [];
    const started: TurnInput[] = [];
    const released: unknown[] = [];
    const deps: MovePressDeps = {
        titleOf: () => "Win at Settlers",
        move: async (id, by) => moves.push([id, by]),
        wordsWait: () => false,
        heldWords: () => [],
        release: async (id, ids) => released.push([id, ids]),
        runHeld: async () => undefined,
        start: async (turn) => {
            started.push(turn);
            return { id: "r2", async *frames () {} };
        },
        logger: { info: () => undefined },
        ...over,
    };
    return { deps, moves, started, released };
};
const SHORT: Partial<PersistedAgent> = { ending: { kind: "failed", failure: "omen wants its disk back", code: "sandbox-disk-low" } };

test("a chat its runner refused is moved and carried on by the one press, as whoever pressed", async () => {
    const { deps, moves, started } = harness();
    await pressMoveHere(deps, onRunner(), PERSON);
    expect(moves).toEqual([["breeze-4vhr", { kind: "person", name: "Ada" }]]);
    expect(started).toEqual([expect.objectContaining({ conversationId: "breeze-4vhr", resume: "continued", actor: "ada@corp.com" })]);
    expect(started[0]?.sessionId).toBeUndefined();
});

test.each<[string, Partial<PersistedAgent>, Partial<MovePressDeps>]>([
    ["one that ended well", { ending: { kind: "idle" } }, {}],
    ["one that failed at something a move does not change", { ending: { kind: "failed", failure: "Overloaded" } }, {}],
    ["one whose own words go next", {}, { wordsWait: () => true }],
    ["a subagent, whose next turn is its parent's", { placement: { kind: "worktree", branch: "agent/breeze-4vhr", repos: [], runner: "omen", parent: "rocket-8gam" } }, {}],
])("%s is moved, and waits for its next message", async (_what, extra, over) => {
    const { deps, moves, started } = harness(over);
    await pressMoveHere(deps, onRunner(extra), PERSON);
    expect(moves).toHaveLength(1);
    expect(started).toEqual([]);
});

test("the words a runner's short disk held go out with the move, and nothing else is started", async () => {
    const { deps, moves, started, released } = harness({ heldWords: () => ["m1"], wordsWait: () => true });
    await pressMoveHere(deps, onRunner(SHORT), PERSON);
    expect(moves).toHaveLength(1);
    expect(released).toEqual([["breeze-4vhr", ["m1"]]]);
    expect(started).toEqual([]);
});

test("a turn the refusal kept at the door runs again here, as the person's press or an agent's", async () => {
    const ran: unknown[] = [];
    const { deps, started } = harness({
        runHeld: async (...asked) => {
            ran.push(asked);
            return { id: "r2", async *frames () {} };
        },
    });
    await pressMoveHere(deps, onRunner(SHORT), PERSON);
    await pressMoveHere(deps, onRunner(SHORT), { ...PERSON, pressed: { conversationId: "rocket-8gam", why: "omen is short of disk" } });
    expect(ran).toEqual([["breeze-4vhr", undefined, true], ["breeze-4vhr", undefined, undefined]]);
    expect(started).toEqual([]);
});

test("an agent's press is said as its own conversation's, or another's by its title, with its case", async () => {
    const { deps, moves } = harness();
    await pressMoveHere(deps, onRunner(), { ...PERSON, pressed: { conversationId: "breeze-4vhr", why: "it drives marta" } });
    await pressMoveHere(deps, onRunner(), { ...PERSON, pressed: { conversationId: "rocket-8gam", why: "it drives marta" } });
    expect(moves).toEqual([
        ["breeze-4vhr", { kind: "ownAgent", why: "it drives marta" }],
        ["breeze-4vhr", { kind: "agent", title: "Win at Settlers", why: "it drives marta" }],
    ]);
});

test("a move that is refused starts nothing", async () => {
    const { deps, started } = harness({
        move: async () => {
            throw new Error("the runner is offline");
        },
    });
    await expect(pressMoveHere(deps, onRunner(), PERSON)).rejects.toThrow("offline");
    expect(started).toEqual([]);
});
