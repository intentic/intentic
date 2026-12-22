import type { PreToolUseHookInput, SyncHookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { DEFAULT_SAFETY_POLICY, type SafetyLogEntry } from "@intentic/sandbox-contract/policy/safety-policy";
import { permissionAnswered } from "../conversations/asks/ask-calls.js";
import { parkedCards } from "../conversations/actor/parked-cards.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { PROJECT_INSTALL_RULE, type ProjectInstallGate } from "../agent/providers/project-installs.js";
import { commandGateHooks, type CommandGuardOptions, consultWith, createCommandGuard, HOOK_CARD_BUDGET_MS, vendorSubject } from "./command-guard.js";
import { ASKED_IN, askHarness, personGateCases, raisedCard } from "./person-gate.testing.js";
import { NO_TAINT } from "./turn-taint.js";

// The command gate's ask in a conversation's live turn, through Claude Code's PreToolUse hook: a call that cannot wait
// for it answers that its card is still up, and the same command again waits on that card, in this turn or a later one.

const cards = parkedCards(memoryFleet().conversations);
const FORCE_PUSH = "git push --force origin main";
const logged: SafetyLogEntry[] = [];
const h = askHarness({
    answered: async (need, outcome) =>
        permissionAnswered(
            // SAFETY: a command's answer reaches the safety log alone here.
            { safetyLog: { answered: async (at: number, answer: SafetyLogEntry["answer"], became: SafetyLogEntry["outcome"]) => void Object.assign(logged.find((row) => row.at === at) ?? {}, { answer, outcome: became }) } } as unknown as Parameters<typeof permissionAnswered>[0],
            need.subject,
            outcome,
            need.conversationId,
        ),
});
beforeEach(() => {
    h.reset();
    logged.length = 0;
});

// One turn's gate as Claude Code's hook drives it, with a judge that asks about everything it is shown.
const turnGate = (options: Partial<CommandGuardOptions> = {}) => {
    const judged: string[] = [];
    const matchers = commandGateHooks({
        cards,
        held: { ...h.deps, conversationId: ASKED_IN },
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
    return { run, judged, timeout: hook?.timeout };
};

const reasonOf = (out: SyncHookJSONOutput): string => {
    const specific = out.hookSpecificOutput;
    return specific?.hookEventName === "PreToolUse" ? (specific.permissionDecisionReason ?? "") : "";
};

test("an unanswered card answers that it is still up before Claude Code's 600 s, and stays up", async () => {
    // The CLI drops a hook at its matcher's timeout; the gate's own answer comes a minute earlier.
    expect(turnGate().timeout).toBe(600);
    expect(HOOK_CARD_BUDGET_MS).toBeLessThan(600_000);
    const out = await turnGate({ budgetMs: 30 }).run(FORCE_PUSH);
    expect(out.hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    expect(reasonOf(out)).toBe(
        "Still waiting for the owner: a card asks them to allow running this command. It has not run yet, and nothing failed or refused it. " +
            "The card stays up until they answer: make exactly the same call again to wait for their answer, and if they allow it after this " +
            "turn ends you are woken to make it then. Do not look for another way to do the same thing.",
    );
    expect(h.frames.map((event) => event.kind)).toEqual(["permission"]);
    expect((await h.all()).map((need) => need.status)).toEqual(["open"]);
});

const INSTALLS: ProjectInstallGate = { placement: { kind: "shared" }, root: WORKSPACE_ROOT, mode: "ask", canInstall: true, grants: undefined, rule: PROJECT_INSTALL_RULE };

// 2026-12-21: the install card, asked ahead of the safety tiers, waited with no budget, so the CLI cut its hook at 600 s.
test("an unanswered install card answers that it is still up within the hook's budget too", async () => {
    expect(reasonOf(await turnGate({ installs: INSTALLS, budgetMs: 30 }).run("pnpm add zod"))).toMatch(/^Still waiting for the owner: a card asks them to allow this project install\./);
    expect(h.frames.map((event) => event.kind)).toEqual(["permission"]);
});

describe.each([
    ["a command the judge asks about", FORCE_PUSH, undefined],
    ["an install the owner asks to approve", "pnpm add zod", INSTALLS],
])("%s", (_asked, program, installs) => {
    personGateCases({
        harness: h,
        // A gate of its own per call, as each turn's is: what a card's yes leaves is the pipeline's, never this gate's memory.
        call: (signal) =>
            consultWith(
                createCommandGuard({
                    cards,
                    held: { ...h.deps, conversationId: ASKED_IN },
                    policy: DEFAULT_SAFETY_POLICY,
                    judging: "on",
                    unattended: false,
                    signal: signal ?? new AbortController().signal,
                    taint: NO_TAINT,
                    judge: async () => ({ decision: "ask", sentence: "Discards whatever commits origin has." }),
                    installs,
                }),
                program,
                vendorSubject("Bash"),
                () => {},
            ),
        ran: (outcome) => outcome.allow,
        said: (outcome) => (outcome.allow ? "" : outcome.reason),
        standing: "any",
        drawnWithoutATurn: true,
    });
});

test("the same command again waits on the same card and goes on the owner's yes, judged and logged once", async () => {
    const gate = turnGate({ budgetMs: 30 });
    expect(reasonOf(await gate.run(FORCE_PUSH))).toContain("Still waiting for the owner");
    const card = await raisedCard(h);
    const again = gate.run(FORCE_PUSH);
    expect(await h.reply({ kind: "permission", requestId: card.requestId, decision: "once" })).toBe("settled");
    expect(await again).toEqual({});
    expect(h.raised()).toHaveLength(1);
    expect(gate.judged).toEqual([FORCE_PUSH]);
    expect(logged.map((row) => [row.outcome, row.answer])).toEqual([["allowed", "allowed"]]);
    // The yes stands for the rest of the turn.
    expect(await gate.run(FORCE_PUSH)).toEqual({});
    expect(h.raised()).toHaveLength(1);
});

test("a different command raises its own card, and the same command hears its no once", async () => {
    const gate = turnGate({ budgetMs: 0 });
    expect(reasonOf(await gate.run(FORCE_PUSH))).toContain("Still waiting");
    expect(reasonOf(await gate.run(`${FORCE_PUSH} --tags`))).toContain("Still waiting");
    expect(h.raised()).toHaveLength(2);
    h.deaf = true;
    await h.reply({ kind: "permission", requestId: h.raised()[0]?.requestId ?? "", decision: "deny", feedback: "Push to a branch instead." });
    expect(reasonOf(await gate.run(FORCE_PUSH))).toBe(
        "The owner declined running this command, so it did not run. Their note: Push to a branch instead. Do not look for another way to do the same thing, unless their note asks for it.",
    );
    // Heard: the next try is a new question.
    expect(reasonOf(await gate.run(FORCE_PUSH))).toContain("Still waiting");
    expect(h.raised()).toHaveLength(3);
});

test("a yes given after the turn ended wakes the conversation, and the next turn's same command runs on it unjudged", async () => {
    expect(reasonOf(await turnGate({ budgetMs: 0 }).run(FORCE_PUSH))).toContain("Still waiting");
    h.turnEnds();
    await h.reply({ kind: "permission", requestId: h.raised()[0]?.requestId ?? "", decision: "once" });
    expect(h.woken).toEqual([{ conversationId: ASKED_IN, prompt: expect.stringContaining(FORCE_PUSH) }]);
    expect(h.woken[0]?.prompt).toContain("Run it now with exactly the same command");
    h.turnStarts();
    const next = turnGate({ budgetMs: 0 });
    expect(await next.run(FORCE_PUSH)).toEqual({});
    expect(next.judged).toEqual([]);
    expect(h.raised()).toHaveLength(1);
});
