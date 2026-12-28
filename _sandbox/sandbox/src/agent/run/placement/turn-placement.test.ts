import { CheckoutSpaceRefused } from "../../../system/resources/storage/checkout-space.js";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import type { RepoSync } from "../../../conversations/land/sync.js";
import type { ConversationWorktree } from "../../../conversations/worktrees/worktrees.js";
import type { Wake } from "../../../conversations/actor/conversation-state.js";
import type { TurnCloser } from "./turn-close.js";
import { cardsFramed, conversationIdentity, type Placement, placedTurn, worktreeFrame } from "./turn-placement.js";
import { opt } from "../../../opt.js";

// The two events a placed turn sends its conversation, and every step of the placement, in one running order.
const recorded = () => {
    const steps: unknown[][] = [];
    const conversations: Pick<ConversationActors, "send"> = {
        send: (id, event) => {
            steps.push(event.kind === "frame" ? ["frame", id, event.frame] : [event.kind, id]);
            return { reply: undefined, settled: Promise.resolve(undefined) } as never;
        },
    };
    return { steps, conversations };
};

const stream = (frames: readonly AgentEvent[], thrown?: unknown) =>
    async function* (): AsyncGenerator<AgentEvent> {
        yield* frames;
        if (thrown !== undefined) {
            throw thrown;
        }
    };

// A placement announcing itself with one frame and landing with another, each step noted where it runs.
const placement = (steps: unknown[][], body: () => AsyncIterable<AgentEvent>): Placement => ({
    async *open() {
        steps.push(["open"]);
        yield { kind: "worktree", branch: "agent/c", base: "abc1234" };
        return body();
    },
    async *land(failed, wake) {
        steps.push(["land", failed, wake]);
        yield { kind: "landed", landed: true };
    },
    close: async (failed) => void steps.push(["close", failed]),
    settled: (ending) => void steps.push(["settled", ending]),
    thrown: "the placement's own words",
});

// The close's first steps, noted where they run; `wake` is what arming the wakes answers.
const closer = (steps: unknown[][], wake: Wake = "none"): TurnCloser => ({
    hush: () => void steps.push(["hush"]),
    armWakes: async () => {
        steps.push(["arm"]);
        return wake;
    },
});

const drain = async (frames: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> => {
    const out: AgentEvent[] = [];
    for await (const frame of frames) {
        out.push(frame);
    }
    return out;
};

// One turn over `place`, answering its frames (or what it threw) and every step but the frames it observed.
const placed = async (steps: unknown[][], conversations: Pick<ConversationActors, "send">, place: Placement, close?: TurnCloser) => {
    const answer = await drain(placedTurn(conversations, "c", place, close)).catch((error: unknown) => error);
    return { answer, steps: steps.filter(([step]) => step !== "frame"), told: steps.filter(([step]) => step === "frame").map(([, , frame]) => frame) };
};

const DONE: AgentEvent = { kind: "done" };
const ADVISORY: AgentEvent = { kind: "error", code: "codex-advisory", message: "Codex couldn't save diagnostic logs to its local database." };

describe("a placed turn", () => {
    test("tells its conversation which of its cards the sandbox answered by itself, and changes nothing else it said", async () => {
        const { steps, conversations } = recorded();
        const card = (requestId: string) => ({ kind: "permission", requestId, toolName: "Bash" }) as const;
        const place = cardsFramed(placement(steps, stream([{ kind: "delta", text: "hi" }, card("alone"), card("waits"), DONE])), {
            waitsOnPerson: async (requestId) => requestId === "waits",
        });
        const said = [{ kind: "delta", text: "hi" }, { ...card("alone"), answeredAlone: true }, card("waits"), DONE] as const;
        const turn = await placed(steps, conversations, place, closer(steps));
        expect(turn.told).toStrictEqual([...said]);
        expect(turn.answer).toStrictEqual([{ kind: "worktree", branch: "agent/c", base: "abc1234" }, ...said, { kind: "landed", landed: true }]);
    });

    test("observes only its body's frames, lands after a clean body, and always closes, settles and announces", async () => {
        const { steps, conversations } = recorded();
        const turn = await placed(steps, conversations, placement(steps, stream([{ kind: "delta", text: "hi" }, DONE])), closer(steps));
        expect(turn.answer).toStrictEqual([{ kind: "worktree", branch: "agent/c", base: "abc1234" }, { kind: "delta", text: "hi" }, DONE, { kind: "landed", landed: true }]);
        expect(turn.told).toStrictEqual([{ kind: "delta", text: "hi" }, DONE]);
        expect(turn.steps).toStrictEqual([["open"], ["hush"], ["arm"], ["land", false, "none"], ["close", false], ["settle", "c"], ["settled", "finished"]]);
    });

    const aborted = Object.assign(new Error("aborted"), { name: "AbortError" });
    const crashed = new Error("the harness crashed");
    test.each<[string, readonly AgentEvent[], unknown, Wake, readonly unknown[][], readonly unknown[]]>([
        // The wake it armed is the turn that finishes the work: the land is told, and the ending says so.
        ["armed a wake: its land is told, and it ends awaiting it", [DONE], undefined, "own", [["land", false, "own"], ["close", false], ["settle", "c"], ["settled", "awaiting-wake"]], [DONE]],
        [
            "emitted an error frame: failed, for the land and the books",
            [{ kind: "error", message: "died" }, DONE],
            undefined,
            "none",
            [["land", true, "none"], ["close", true], ["settle", "c"], ["settled", "failed"]],
            [{ kind: "error", message: "died" }, DONE],
        ],
        [
            "was warned by its runtime and went on: not failed, so its work lands by itself",
            [ADVISORY, DONE],
            undefined,
            "none",
            [["land", false, "none"], ["close", false], ["settle", "c"], ["settled", "finished"]],
            [ADVISORY, DONE],
        ],
        // What it left running is judged and its wakes armed all the same, once, before its books close.
        ["threw: failed in the error's own words, and never landed", [], crashed, "none", [["close", true], ["settle", "c"], ["settled", "failed"]], [{ kind: "error", message: "the harness crashed" }]],
        ["was stopped: not failed, and never landed", [], aborted, "own", [["close", false], ["settle", "c"], ["settled", "stopped"]], []],
    ])("that %s", async (_case, frames, thrown, wake, ending, told) => {
        const { steps, conversations } = recorded();
        const turn = await placed(steps, conversations, placement(steps, stream(frames, thrown)), closer(steps, wake));
        expect(turn.steps).toStrictEqual([["open"], ["hush"], ["arm"], ...ending]);
        expect(turn.told).toStrictEqual([...told]);
        if (thrown !== undefined) {
            expect(turn.answer).toBe(thrown);
        }
    });

    const unopened = (steps: unknown[][], error: Error): Placement => ({
        ...placement(steps, stream([])),
        async *open() {
            yield* [];
            throw error;
        },
    });

    test("whose placement fails to open is failed before any body ran", async () => {
        const { steps, conversations } = recorded();
        const error = new Error("no worktree");
        const turn = await placed(steps, conversations, unopened(steps, error));
        expect(turn.answer).toBe(error);
        expect(turn.steps).toStrictEqual([["close", true], ["settle", "c"], ["settled", "failed"]]);
    });

    // Said once as a refusal the client knows by its code, not thrown; nobody's composer holds an unattended turn's words.
    test("whose checkout the disk has no room for is refused once, settles, and does not run or land", async () => {
        const error = new CheckoutSpaceRefused(3_100_000_000, 13_000_000_000);
        const refusal = { kind: "error", code: "sandbox-disk-low", message: error.message, own: true } as const;
        const { steps, conversations } = recorded();
        const turn = await placed(steps, conversations, unopened(steps, error));
        expect(turn.answer).toEqual([refusal, DONE]);
        expect(turn.told).toEqual([refusal]);
        expect(turn.steps).toEqual([["close", true], ["settle", "c"], ["settled", "failed"]]);
        expect(await drain(placedTurn(conversations, "c", unopened(steps, error), undefined, true))).toEqual([{ ...refusal, unattended: true }, DONE]);
    });

    // A turn's ending never fails on what it left running.
    test("whose wakes could not be armed still lands, closes and settles, as awaiting nothing", async () => {
        const { steps, conversations } = recorded();
        const turn = await placed(steps, conversations, placement(steps, stream([DONE])), { hush: () => undefined, armWakes: () => Promise.reject(new Error("no watchers")) });
        expect(turn.steps).toStrictEqual([["open"], ["land", false, "none"], ["close", false], ["settle", "c"], ["settled", "finished"]]);
    });

    // A close that throws must not leave the conversation running: settled, it takes the next turn.
    test("whose placement fails to close still settles and announces, and the close's error propagates", async () => {
        const { steps, conversations } = recorded();
        const error = new Error("books unreadable");
        const turn = await placed(steps, conversations, { ...placement(steps, stream([DONE])), close: () => Promise.reject(error) }, closer(steps));
        expect(turn.answer).toBe(error);
        expect(turn.steps.slice(-2)).toStrictEqual([["settle", "c"], ["settled", "finished"]]);
    });
});

test("a review an agent opens on its subagent's work hangs under that work and names the agent it reports to; a person's names nobody", () => {
    const opened = (actor: string) =>
        conversationIdentity({ prompt: "review it", freshOf: { conversationId: "sub-a", kind: "review" }, actor }, "sub-r", { isolated: true, runner: undefined }, 7);
    expect(opened("agent:home-1")).toMatchObject({ startedBy: "agent:sub-a", fresh: { of: "sub-a", kind: "review", at: 7, by: "home-1" } });
    expect(opened("ada@example.com").fresh).toStrictEqual({ of: "sub-a", kind: "review", at: 7 });
});

describe("where the branch stands", () => {
    const composed = (...repos: ConversationWorktree["repos"]): ConversationWorktree => ({ cwd: "/w", branch: "agent/c", repos, fence: undefined, elsewhere: [] });
    const synced = (repo: string, commits: number, blocked?: true): RepoSync => ({ repo, onto: "f".repeat(40), commits, moved: [], overlap: [], ...opt("blocked", blocked) });
    const WEB = { repo: "web", base: "b".repeat(40) };
    const ROOT = { repo: "root", base: "a".repeat(40) };

    test("names the root repo's base, or the first repo's without one, and where a rebase moved it", () => {
        expect(worktreeFrame(composed(WEB, ROOT), new Map(), true, [])).toStrictEqual({ kind: "worktree", branch: "agent/c", base: "aaaaaaa" });
        expect(worktreeFrame(composed(WEB), new Map(), true, []).base).toBe("bbbbbbb");
        expect(worktreeFrame(composed(ROOT), new Map([["root", "c".repeat(40)]]), true, []).base).toBe("ccccccc");
    });

    // The shinobi-society audit (2026-11-17): a catch-up between two tool calls must not read as one the agent waited for.
    test("counts what a rebase moved, names what it could not and says when it ran", () => {
        const all = [synced("root", 2), synced("web", 3), synced("docs", 0, true)];
        expect(worktreeFrame(composed(ROOT), new Map(), true, all, "between-tools").sync).toStrictEqual({ commits: 5, blocked: ["docs"], cause: "between-tools" });
    });
});
