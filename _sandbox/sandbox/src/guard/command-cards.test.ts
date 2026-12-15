import { randomUUID } from "node:crypto";
import type { PreToolUseHookInput, SyncHookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { DEFAULT_SAFETY_POLICY, type SafetyLogEntry } from "@intentic/sandbox-contract/policy/safety-policy";
import { parkedCards } from "../conversations/actor/parked-cards.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import type { HeldCommandCards } from "./command-cards.js";
import { commandGateHooks, type CommandGuardOptions, HOOK_CARD_BUDGET_MS } from "./command-guard.js";
import { createHeldCards } from "./held-cards.js";
import { NO_TAINT } from "./turn-taint.js";

// The command gate's card in a conversation's live turn, through Claude Code's PreToolUse hook: a call that cannot wait
// for it answers that it is still up, the same command again waits on that card, and the turn's close holds for it.

const cards = parkedCards(memoryFleet().conversations);
const FORCE_PUSH = "git push --force origin main";

// One conversation's live turn: where its cards are drawn, the turn's close it is held for, and that turn's end.
const conversation = () => {
    const conversationId = `conv-${randomUUID()}`;
    const frames: AgentEvent[] = [];
    const wakes: string[] = [];
    const heldCards = createHeldCards(async (_conversationId, prompt) => void wakes.push(prompt));
    const turn = Promise.withResolvers<void>();
    const held: HeldCommandCards = {
        conversationId,
        cards: { cards, liveRun: (id) => (id === undefined ? undefined : { conversationId: id, push: (event) => frames.push(event) }), observe: () => {}, awaiting: () => {} },
        hold: { held: heldCards, finished: () => turn.promise },
    };
    const raised = () => frames.filter((event): event is Extract<AgentEvent, { kind: "permission" }> => event.kind === "permission");
    return { conversationId, held, frames, wakes, heldCards, raised, endTurn: () => turn.resolve() };
};

// One turn's gate as Claude Code's hook drives it, with a judge that asks about everything it is shown.
const turnGate = (held: HeldCommandCards, options: Partial<CommandGuardOptions> = {}) => {
    const logged: SafetyLogEntry[] = [];
    const judged: string[] = [];
    const matchers = commandGateHooks({
        cards,
        held,
        policy: DEFAULT_SAFETY_POLICY,
        judging: "on",
        unattended: false,
        push: () => {},
        signal: new AbortController().signal,
        taint: NO_TAINT,
        judge: async (program) => {
            judged.push(program);
            return { decision: "ask", sentence: "Discards whatever commits origin has." };
        },
        log: (entry) => logged.push(entry),
        answered: (at, answer, outcome) => Object.assign(logged.find((row) => row.at === at) ?? {}, { answer, outcome }),
        ...options,
    }).PreToolUse;
    const hook = matchers?.find((matcher) => matcher.matcher === "Bash");
    const callback = hook?.hooks[0];
    if (callback === undefined) {
        throw new Error("the gate wired no PreToolUse hook for Bash");
    }
    const run = async (command: string): Promise<SyncHookJSONOutput> => {
        const input: PreToolUseHookInput = { session_id: "s", transcript_path: "", cwd: "", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: "t" };
        const out = await callback(input, undefined, { signal: new AbortController().signal });
        if ("async" in out) {
            throw new Error("the gate answered a PreToolUse hook asynchronously");
        }
        return out;
    };
    return { run, logged, judged, timeout: hook?.timeout };
};

const reasonOf = (out: SyncHookJSONOutput): string => {
    const specific = out.hookSpecificOutput;
    return specific?.hookEventName === "PreToolUse" ? (specific.permissionDecisionReason ?? "") : "";
};

// Settles what the call set going before it reaches its card, with no clock to wait on (fake timers hold every one).
const until = async (done: () => boolean): Promise<void> => {
    for (let turns = 0; !done(); turns += 1) {
        if (turns > 10_000) {
            throw new Error("the gate never raised its card");
        }
        await Promise.resolve();
    }
};

test("an unanswered card answers that it is still up before Claude Code's 600 s, and stays up", async () => {
    jest.useFakeTimers();
    try {
        const c = conversation();
        const gate = turnGate(c.held);
        // The CLI drops a hook at its matcher's timeout; the gate's own answer comes a minute earlier.
        expect(gate.timeout).toBe(600);
        expect(HOOK_CARD_BUDGET_MS).toBeLessThan(600_000);
        const pending = gate.run(FORCE_PUSH);
        await until(() => c.raised().length === 1);
        jest.advanceTimersByTime(HOOK_CARD_BUDGET_MS);
        const out = await pending;
        expect(out.hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
        expect(reasonOf(out)).toContain("Still waiting for the owner: a card asks them to approve this command");
        expect(reasonOf(out)).toContain("Nothing failed and nothing refused it.");
        expect(reasonOf(out)).toContain("the same command run again with exactly the same text runs on that approval");
        expect(reasonOf(out)).toContain("Do not run something else that does the same thing.");
        // Still up: no resolution frame, and the turn's close would hold for it.
        expect(c.frames.map((event) => event.kind)).toEqual(["permission"]);
        expect(c.heldCards.open(c.conversationId)).toHaveLength(1);
    } finally {
        jest.useRealTimers();
    }
});

test("the same command again waits on the same card and collects the owner's yes, judged and logged once", async () => {
    const c = conversation();
    const gate = turnGate(c.held, { budgetMs: 30 });
    expect(reasonOf(await gate.run(FORCE_PUSH))).toContain("Still waiting for the owner");
    const again = gate.run(FORCE_PUSH);
    await until(() => c.frames.length > 0);
    const [card] = c.raised();
    expect(c.raised()).toHaveLength(1);
    expect(cards.resolve({ kind: "permission", requestId: card?.requestId ?? "", decision: "once" })).toBe("settled");
    expect(await again).toEqual({});
    expect(c.raised()).toHaveLength(1);
    expect(gate.judged).toEqual([FORCE_PUSH]);
    expect(gate.logged.map((row) => [row.outcome, row.answer])).toEqual([["allowed", "allowed"]]);
    // Collected: the close has nothing to hold for, and the yes stands for the rest of the turn as one given in it does.
    expect(c.heldCards.open(c.conversationId)).toEqual([]);
    expect(await gate.run(FORCE_PUSH)).toEqual({});
    expect(c.raised()).toHaveLength(1);
});

test("a different command raises its own card, and a decline is collected by the same command once", async () => {
    const c = conversation();
    const gate = turnGate(c.held, { budgetMs: 0 });
    expect(reasonOf(await gate.run(FORCE_PUSH))).toContain("Still waiting");
    expect(reasonOf(await gate.run(`${FORCE_PUSH} --tags`))).toContain("Still waiting");
    expect(c.raised()).toHaveLength(2);
    cards.resolve({ kind: "permission", requestId: c.raised()[0]?.requestId ?? "", decision: "deny", feedback: "Push to a branch instead." });
    await until(() => c.frames.some((event) => event.kind === "resolved"));
    expect(reasonOf(await gate.run(FORCE_PUSH))).toBe("Push to a branch instead.");
    // Collected once: the next try is a new question.
    expect(reasonOf(await gate.run(FORCE_PUSH))).toContain("Still waiting");
    expect(c.raised()).toHaveLength(3);
});

test("a yes given after the turn ended wakes the conversation, and the next turn's same command runs on it", async () => {
    const c = conversation();
    expect(reasonOf(await turnGate(c.held, { budgetMs: 0 }).run(FORCE_PUSH))).toContain("Still waiting");
    // The agent ends its turn; the close holds for the card it left up.
    const closing = c.heldCards.hold(c.conversationId, undefined);
    cards.resolve({ kind: "permission", requestId: c.raised()[0]?.requestId ?? "", decision: "once" });
    await closing;
    c.endTurn();
    expect(c.wakes).toHaveLength(1);
    expect(c.wakes[0]).toContain(FORCE_PUSH);
    expect(c.wakes[0]).toContain("Run it now with exactly the same command");
    // The turn the wake starts has a gate of its own, and the same command passes on the carried yes, unjudged.
    const next = turnGate(c.held, { budgetMs: 0 });
    expect(await next.run(FORCE_PUSH)).toEqual({});
    expect(next.judged).toEqual([]);
    expect(c.raised()).toHaveLength(1);
});
