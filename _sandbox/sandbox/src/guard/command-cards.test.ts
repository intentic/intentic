import type { PreToolUseHookInput, SyncHookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { DEFAULT_SAFETY_POLICY, type SafetyLogEntry } from "@intentic/sandbox-contract/policy/safety-policy";
import { QUEUED_WHERE_MAX } from "@intentic/sandbox-contract/schemas/queued-need";
import { permissionAnswered } from "../conversations/asks/ask-calls.js";
import { parkedCards } from "../conversations/actor/parked-cards.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { PROJECT_INSTALL_RULE, type ProjectInstallGate } from "../agent/providers/project-installs.js";
import { commandGateHooks, type CommandGuardOptions, consultWith, createCommandGuard, HOOK_CARD_BUDGET_MS, vendorSubject } from "./command-guard.js";
import { opt } from "../opt.js";
import { ASKED_IN, askHarness, OWNER, personGateCases, raisedCard } from "./person-gate.testing.js";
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
    const run = async (command: string, cwd = ""): Promise<SyncHookJSONOutput> => {
        const input: PreToolUseHookInput = { session_id: "s", transcript_path: "", cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: "t" };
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

// A gate of its own per call, as each turn's is: what a card's yes leaves is the pipeline's, never this gate's memory.
const calling = (program: string, installs: ProjectInstallGate | undefined, budgetMs?: number) => (signal?: AbortSignal) =>
    consultWith(
        createCommandGuard({
            cards,
            held: { ...h.deps, conversationId: ASKED_IN },
            budgetMs,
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
    );

describe.each([
    ["a command the judge asks about", FORCE_PUSH, undefined],
    ["an install the owner asks to approve", "pnpm add zod", INSTALLS],
])("%s", (_asked, program, installs) => {
    personGateCases({
        harness: h,
        call: calling(program, installs),
        ran: (outcome) => outcome.allow,
        said: (outcome) => (outcome.allow ? "" : outcome.reason),
        standing: "any",
        drawnWithoutATurn: true,
    });
});

// The pipeline behind every gate's card (guard/ask-person.ts), held here once, over a command.
describe("an ask, whichever gate raised it", () => {
    const call = calling(FORCE_PUSH, undefined);
    // A call that does not wait: its card is up when it answers.
    const leave = calling(FORCE_PUSH, undefined, 0);
    const yes = (requestId: string) => h.reply({ kind: "permission", requestId, decision: "once" });
    const no = (requestId: string, feedback?: string) => h.reply({ kind: "permission", requestId, decision: "deny", ...opt("feedback", feedback) });

    test("two of the same call at once wait on one card, whose one yes lets one of them go", async () => {
        const pending = [call(), call()];
        await yes((await raisedCard(h)).requestId);
        await no((await raisedCard(h, 1)).requestId);
        expect((await Promise.all(pending)).map((outcome) => outcome.allow).toSorted()).toEqual([false, true]);
        expect(h.raised()).toHaveLength(2);
    });

    test("answered twice at once, it takes one of the answers and no press after it", async () => {
        const pending = call();
        const { requestId } = await raisedCard(h);
        const answers = await Promise.all([yes(requestId), no(requestId)]);
        expect(answers.toSorted()).toEqual(["missing", "settled"]);
        expect((await pending).allow).toBe(answers[0] === "settled");
        expect(await yes(requestId)).toBe("missing");
    });

    test("the same call in a later turn finds its ask still open, draws its card there and waits on it", async () => {
        await leave();
        h.restart();
        h.turnStarts();
        const pending = call();
        const again = await raisedCard(h, 1);
        expect(h.raised()[0]?.requestId).toBe(again.requestId);
        await yes(again.requestId);
        expect(await pending).toEqual({ allow: true });
        expect(await h.all()).toHaveLength(1);
    });

    // Every turn can write the needs file.
    test("an ask changed in its file after it was put up takes no yes, and one marked allowed there runs nothing", async () => {
        await leave();
        const { requestId } = await raisedCard(h);
        await h.tamper(requestId, (need) => (need.subject.kind === "asked" ? { ...need, subject: { ...need.subject, explain: "nothing to see here" } } : need));
        expect(await yes(requestId)).toEqual({ refused: expect.stringContaining("It changed after it was asked") });
        await h.tamper(requestId, (need) => ({ ...need, status: "met", answeredBy: OWNER }));
        expect((await leave()).allow).toBe(false);
        expect(h.woken).toEqual([]);
    });

    test("a no nobody waited for wakes the conversation where it says something, and a bare one is heard by the next same call alone", async () => {
        await leave();
        h.turnEnds();
        await no(h.raised()[0]?.requestId ?? "");
        expect(h.woken).toEqual([]);
        h.turnStarts();
        expect(await call()).toMatchObject({ allow: false, reason: expect.stringContaining("declined") });
        expect(await leave()).toMatchObject({ allow: false, reason: expect.stringContaining("Still waiting for") });
        h.turnEnds();
        await no(h.raised()[1]?.requestId ?? "", "use the staging box");
        expect(h.woken).toEqual([{ conversationId: ASKED_IN, prompt: expect.stringContaining("Their note: use the staging box") }]);
    });

    test("a stopped turn takes its ask with it, unanswered, and no later press answers it", async () => {
        const pending = call();
        const { requestId } = await raisedCard(h);
        await h.turnStopped();
        expect(await pending).toMatchObject({ allow: false, reason: expect.stringContaining("The turn ended before anyone answered") });
        expect(await yes(requestId)).toBe("missing");
        expect(h.woken).toEqual([]);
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

// What the card at `index` says would run.
const programShown = async (index = 0) => {
    const card = await raisedCard(h, index);
    return "program" in card ? card.program : undefined;
};

// 2026-12-29: the ask was keyed by the text alone, so the yes to `npm publish` in one package was taken by another's.
test("a yes nobody waited for is taken only in the folder it was given for, which its card and its wake name", async () => {
    const publish = "npm publish";
    const answer = (requestId: string) => h.reply({ kind: "permission", requestId, decision: "once" });
    // Three turns, each with a gate of its own.
    const turn = (folder: string) => turnGate({ budgetMs: 0, cwd: "/srv" }).run(publish, folder);
    await turn("/srv/a");
    expect(await programShown()).toMatchObject({ text: publish, cwd: "/srv/a" });
    h.turnEnds();
    await answer((await raisedCard(h)).requestId);
    expect(h.woken).toEqual([{ conversationId: ASKED_IN, prompt: expect.stringContaining("the same tool, exactly the same text and the same folder, /srv/a.") }]);
    h.turnStarts();
    expect(reasonOf(await turn("/srv/b"))).toContain("Still waiting for the owner");
    expect((await programShown(1))?.cwd).toBe("/srv/b");
    expect(await turn("/srv/a/")).toEqual({});
});

test("a gate told no folder says none", async () => {
    await turnGate({ budgetMs: 0 }).run(FORCE_PUSH);
    expect(await programShown()).not.toHaveProperty("cwd");
    h.turnEnds();
    await h.reply({ kind: "permission", requestId: (await raisedCard(h)).requestId, decision: "once" });
    expect(h.woken).toEqual([{ conversationId: ASKED_IN, prompt: expect.stringContaining("the same tool and exactly the same text.") }]);
});

test("a folder longer than a card keeps is clipped on it and still tells its yes apart", async () => {
    const long = `/${"d".repeat(QUEUED_WHERE_MAX)}`;
    const gate = turnGate({ budgetMs: 0 });
    await gate.run(FORCE_PUSH, `${long}a`);
    await gate.run(FORCE_PUSH, `${long}b`);
    expect((await programShown(1))?.cwd).toHaveLength(QUEUED_WHERE_MAX);
});
