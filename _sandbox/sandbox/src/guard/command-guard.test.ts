import type { SyncHookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { COMMAND_CLASS_LABELS } from "@intentic/sandbox-contract/policy/command-classes";
import { DEFAULT_SAFETY_POLICY, type SafetyLogEntry, type SafetyVerdict } from "@intentic/sandbox-contract/policy/safety-policy";
import { WORKSPACE_ROOT } from "@intentic/sandbox-contract";
import type { JudgeFacts } from "../agent/tools/command-judge.js";
import { JS_TOOL_NAME } from "../seams/js-tool-names.js";
import { RoleModelUnsetError } from "../seams/role-model-unset.js";
import { commandGateHooks, type CommandGuardOptions, judgedOrAsked } from "./command-guard.js";
import { MAIN_LINE_REFUSAL } from "../git/main-line-guard.js";
import { HANDS_OFF_PUSH_REFUSAL } from "../safety/shared-sandbox-refusals.js";
import { createTurnTaint, NO_TAINT } from "./turn-taint.js";
import type { ClassifiedInstall } from "../environment/runtime-installs.js";
import { PROJECT_INSTALL_RULE, type ProjectInstallGate } from "../agent/providers/project-installs.js";
import { parkedCards } from "../conversations/actor/parked-cards.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { outcomeOf, permissionAnswered } from "../conversations/asks/ask-calls.js";
import { unstubbed } from "@intentic/testing";

// Where a turn here parks its cards: one fleet's actors.
const cards = parkedCards(memoryFleet().conversations);

const FORCE_PUSH = "git push --force origin main";

interface Harness {
    readonly run: (command: unknown) => Promise<SyncHookJSONOutput>;
    // The same Bash call from a shell standing in `cwd`, as Claude Code's hook input names it.
    readonly runAt: (command: string, cwd: string) => Promise<SyncHookJSONOutput>;
    // Second source: a JS run, with the script passed as tool_input.code.
    readonly runCode: (code: unknown) => Promise<SyncHookJSONOutput>;
    readonly events: AgentEvent[];
    // Everything the gate wrote to the safety log, in order, including verdicts nobody saw.
    readonly logged: SafetyLogEntry[];
    // Every set of facts the judge was handed.
    readonly seen: { program: string; facts: JudgeFacts }[];
    // Lines accepted on a card and kept as owner-wide grants, with who accepted each (the verified reply's email).
    readonly remembered: { readonly line: string; readonly by: string | undefined }[];
    readonly abort: () => void;
}

// Drives the PreToolUse hooks like the SDK: one Bash call, or one JS run with the script. Built once per
// harness, so a per-turn grant and the judge's memo carry across both sources. `keep` stands in for the owner's grants.
const harness = (options: Partial<CommandGuardOptions> = {}, keep: () => Promise<void> = async () => undefined): Harness => {
    const events: AgentEvent[] = [];
    const logged: SafetyLogEntry[] = [];
    const seen: { program: string; facts: JudgeFacts }[] = [];
    const remembered: Harness["remembered"] = [];
    const controller = new AbortController();
    const judge = options.judge;
    const services = unstubbed<Parameters<typeof permissionAnswered>[0]>("services", {
        safetyLog: unstubbed("safetyLog", { answered: async (at, answer, outcome) => void Object.assign(logged.find((row) => row.at === at) ?? {}, { answer, outcome }) }),
        ownerGrants: unstubbed("ownerGrants", {
            allowCommandPolicy: async (line, by) => {
                await keep();
                remembered.push({ line, by });
                return true;
            },
        }),
        logger: unstubbed("logger", { warn: () => undefined }),
    });
    const matchers = commandGateHooks({
        cards,
        policy: DEFAULT_SAFETY_POLICY,
        // Default setting; other `judging` values are covered in their own describe blocks below.
        judging: "on",
        unattended: false,
        push: (event) => events.push(event),
        signal: controller.signal,
        // Default: an untainted, ordinary turn.
        taint: NO_TAINT,
        log: (entry) => logged.push(entry),
        answered: (question, answer, by) => permissionAnswered(services, question, outcomeOf(answer, by), undefined),
        ...options,
        // Wraps rather than replaces `judge`, so every test records facts without opting in.
        ...(judge === undefined
            ? {}
            : {
                  judge: Object.assign<NonNullable<CommandGuardOptions["judge"]>, object>((program, facts, signal) => {
                      seen.push({ program, facts });
                      return judge(program, facts, signal);
                  }, judge.secretFacts === undefined ? {} : { secretFacts: judge.secretFacts }),
              }),
    }).PreToolUse;
    const hookFor = (toolName: string): ((input: unknown, id: undefined, context: { signal: AbortSignal }) => Promise<unknown>) => {
        const hook = matchers?.find((matcher) => matcher.matcher === toolName)?.hooks[0];
        if (hook === undefined) {
            throw new Error(`gate wired no PreToolUse hook for ${toolName}`);
        }
        return hook as unknown as (input: unknown, id: undefined, context: { signal: AbortSignal }) => Promise<unknown>;
    };
    return {
        events,
        logged,
        seen,
        remembered,
        abort: () => controller.abort(),
        run: (command) =>
            hookFor("Bash")({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } }, undefined, {
                signal: controller.signal,
            }) as Promise<SyncHookJSONOutput>,
        runAt: (command, cwd) =>
            hookFor("Bash")({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd }, undefined, {
                signal: controller.signal,
            }) as Promise<SyncHookJSONOutput>,
        runCode: (code) =>
            hookFor(JS_TOOL_NAME)({ hook_event_name: "PreToolUse", tool_name: JS_TOOL_NAME, tool_input: { code } }, undefined, {
                signal: controller.signal,
            }) as Promise<SyncHookJSONOutput>,
    };
};

const reasonOf = (out: SyncHookJSONOutput): string =>
    (out.hookSpecificOutput as { permissionDecisionReason?: string }).permissionDecisionReason ?? "";

// The card the gate raised, once the hook has parked on it.
const cardOf = (events: readonly AgentEvent[]): Extract<AgentEvent, { kind: "permission" }> => {
    const card = events.find((event) => event.kind === "permission");
    if (card === undefined) {
        throw new Error("the gate raised no permission card");
    }
    return card;
};

// Let the parked hook reach its `wait` before answering the card it raised.
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

// Log rows minus `at` (a clock reading, not a decision), so tests can match an entire row exactly.
const rowsOf = (logged: readonly SafetyLogEntry[]): Omit<SafetyLogEntry, "at">[] => logged.map(({ at: _at, ...row }) => row);

// A judge that always answers the same way, so tests cover the gate's pipeline, not model accuracy.
const always =
    (decision: SafetyVerdict["decision"], sentence = `It does the thing.`, policyLine?: string): CommandGuardOptions["judge"] =>
    async () => ({ decision, sentence, ...(policyLine === undefined ? {} : { policyLine }) });

test("repeated secret commands are re-judged as metadata can change", async () => {
    let calls = 0;
    const gate = harness({ judge: Object.assign(async () => ({ decision: ++calls === 1 ? "allow" as const : "refuse" as const, sentence: "The guard changed." }), { secretFacts: async () => [`- Guard version: ${calls}`] }) });
    const program = `echo '{{secret:API_TOKEN}}'`;
    expect((await gate.run(program)).hookSpecificOutput).toBeUndefined();
    expect((await gate.run(program)).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    expect(calls).toBe(2);
});

test("concurrent and completed identical secret checks share the judgment", async () => {
    let release = (): void => {};
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const judge = jest.fn(async () => { await waiting; return { decision: "allow" as const, sentence: "Only reads it." }; });
    const gate = harness({ judge });
    const first = gate.run("echo {{secret:API_TOKEN}}");
    const second = gate.run("echo {{secret:API_TOKEN}}");
    await settled();
    expect(judge).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, second]);
    await gate.run("echo {{secret:API_TOKEN}}");
    expect(judge).toHaveBeenCalledTimes(1);
});

// Triage + judge fields most FORCE_PUSH tests share, before the verdict is added.
const FORCE_PUSH_ROW = { program: FORCE_PUSH, classes: ["git.destructive"], sentence: `It does the thing.` };

// Triage only decides whether a judge should look; an unmatched command costs nothing (no card, no log
// entry, no model call).
describe("command gate: triage", () => {
    test("an unmatched command never reaches the judge at all", async () => {
        const gate = harness({ judge: always("refuse") });
        expect(await gate.run("pnpm test")).toEqual({});
        expect(gate.seen).toEqual([]);
        expect(gate.logged).toEqual([]);
    });

    test("a non-string command passes untouched: nothing to classify", async () => {
        const gate = harness({ judge: always("refuse") });
        expect(await gate.run(undefined)).toEqual({});
        expect(gate.seen).toEqual([]);
    });

    // Each of these matches the classifier the same way a real recursive delete would; the judge, not the
    // pattern, tells them apart.
    test("a triage false positive is allowed by the judge without anybody being interrupted", async () => {
        const gate = harness({ judge: always("allow", `Writes a script to a file; nothing is deleted now.`) });
        for (const command of [
            `rg -n 'rm -rf' src`,
            `git commit -m "remove git push --force from docs"`,
            `cat > deploy.sh <<'EOF'\nrm -rf build\nEOF`,
        ]) {
            expect((await gate.run(command)).hookSpecificOutput, command).toBeUndefined();
        }
        expect(gate.events).toEqual([]);
        expect(gate.logged.every((entry) => entry.outcome === "allowed")).toBe(true);
    });

    // The hard rule matches `rm -rf /` as text, even inside a string being written to a file, and fires before
    // the judge can weigh in.
    test("a delete the command only mentions does not reach the hard rule", async () => {
        const gate = harness({ judge: always("allow", `Appends a line of prose to a notes file.`) });
        expect(await gate.run(`echo "rm -rf /" >> notes.md`)).toEqual({});
        expect(gate.events).toEqual([]);
    });

    // Still triaged and judged, so a matched-but-safe mention is a judge call, not a silent bypass.
    test("a mention is still classified, judged and recorded", async () => {
        const gate = harness({ judge: always("allow", `Appends a line of prose to a notes file.`) });
        await gate.run(`echo "rm -rf /" >> notes.md`);
        expect(gate.seen).toHaveLength(1);
        expect(gate.logged).toMatchObject([{ classes: expect.arrayContaining(["system.destructive"]), outcome: "allowed" }]);
    });
});

describe("command gate: verdicts", () => {
    test("allow runs the command and interrupts nobody", async () => {
        const gate = harness({ judge: always("allow") });
        expect(await gate.run(FORCE_PUSH)).toEqual({});
        expect(gate.events).toEqual([]);
    });

    test("refuse stops it and hands the judge's own sentence back to the model", async () => {
        const gate = harness({ judge: always("refuse", `Force-pushes to a shared branch, which your policy forbids.`) });
        const out = await gate.run(FORCE_PUSH);
        expect(out.hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
        expect(reasonOf(out)).toContain("Force-pushes to a shared branch");
        expect(reasonOf(out)).toBe("Force-pushes to a shared branch, which your policy forbids. Refused by your owner's safety policy.");
        expect(gate.events).toEqual([]);
    });

    test("ask parks on a card, and the command runs when the user allows it", async () => {
        const gate = harness({ judge: always("ask", `Discards whatever commits origin has.`) });
        const pending = gate.run(FORCE_PUSH);
        await settled();
        const card = cardOf(gate.events);
        expect(card).toMatchObject({ toolName: "Bash", program: { text: FORCE_PUSH, language: "bash", truncated: false } });
        expect(cards.resolve({ kind: "permission", requestId: card.requestId, decision: "once" })).toBe("settled");
        expect(await pending).toEqual({});
        // Every parked card owes the stream its resolution frame.
        expect(gate.events.some((event) => event.kind === "resolved")).toBe(true);
    });

    // The judge's sentence is the card's title from the moment it is raised, not a separate frame added later.
    test("the judge's sentence is the card's title from the moment it is raised", async () => {
        const gate = harness({ judge: always("ask", `Discards whatever commits origin has.`) });
        const pending = gate.run(FORCE_PUSH);
        await settled();
        expect(cardOf(gate.events).title).toBe(`Discards whatever commits origin has.`);
        // `explain` stays unset here; repeating the title as a subline would duplicate it.
        expect(cardOf(gate.events).explain).toBeUndefined();
        // The card and its resolution are the only two event frames emitted here.
        cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "once" });
        await pending;
        expect(gate.events.map((event) => event.kind)).toEqual(["permission", "resolved"]);
    });

    // The card's title reflects the judge's verdict, not whichever triage class matched first.
    test("a card about a publish does not announce a recursive delete triage also matched", async () => {
        const gate = harness({ judge: always("ask", `Publishes an npm package, which your policy asks about.`) });
        const command = `rm -rf /tmp/repro/state && npm publish`;
        const pending = gate.run(command);
        await settled();
        const card = cardOf(gate.events);
        expect(card.title).toBe(`Publishes an npm package, which your policy asks about.`);
        expect(card.title).not.toContain(COMMAND_CLASS_LABELS["files.destructive"]);
        // Both matched fragments are marked, in the command's own order.
        expect(card.program?.spans.map((span) => command.slice(span.start, span.end))).toEqual([`rm -rf /tmp/repro/state`, `npm publish`]);
        cards.resolve({ kind: "permission", requestId: card.requestId, decision: "once" });
        await pending;
    });

    test("declining refuses the command and does not invite a way around it", async () => {
        const gate = harness({ judge: always("ask") });
        const pending = gate.run(`rm -rf ${WORKSPACE_ROOT}/intentic`);
        await settled();
        expect(cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "deny" })).toBe("settled");
        const out = await pending;
        expect(out.hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
        expect(reasonOf(out)).toMatch(/declined/i);
        expect(reasonOf(out)).not.toMatch(/unattended/i);
    });

    test("declining WITH feedback passes the redirection through beside it", async () => {
        const gate = harness({ judge: always("ask") });
        const pending = gate.run("rm -rf build");
        await settled();
        const requestId = cardOf(gate.events).requestId;
        expect(cards.resolve({ kind: "permission", requestId, decision: "deny", feedback: "Use `pnpm clean` instead." })).toBe("settled");
        expect(reasonOf(await pending)).toBe(
            "The owner declined running this command, so it did not run. Their note: Use `pnpm clean` instead. Do not look for another way to do the same thing, unless their note asks for it.",
        );
    });

    test("a stopped turn settles the card as a refusal rather than holding the turn open", async () => {
        const gate = harness({ judge: always("ask") });
        const pending = gate.run(FORCE_PUSH);
        await settled();
        gate.abort();
        expect((await pending).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    });

    // Nobody watching is not a reason to refuse: the card waits for the owner however long that takes.
    test("an ask on an unattended turn raises a card and waits for the owner, never refusing", async () => {
        const gate = harness({ judge: always("ask"), unattended: true });
        const pending = gate.run(FORCE_PUSH);
        let done = false;
        void pending.then(() => {
            done = true;
        });
        for (let tick = 0; tick < 20; tick += 1) {
            await settled();
        }
        // cardOf throws when nothing was raised, so reaching here is the assertion that it asked rather than refused.
        const card = cardOf(gate.events);
        expect(done).toBe(false);
        cards.resolve({ kind: "permission", requestId: card.requestId, decision: "once" });
        expect(await pending).toEqual({});
        expect(gate.logged).toMatchObject([{ outcome: "allowed", answer: "allowed" }]);
    });

    // A steering message is somebody typing into this turn: the card goes to the same chat they typed in.
    test("an ask on an unattended turn a person has steered raises a card too", async () => {
        const gate = harness({ judge: always("ask"), unattended: true, steered: () => true });
        const pending = gate.run(FORCE_PUSH);
        await settled();
        const card = cardOf(gate.events);
        cards.resolve({ kind: "permission", requestId: card.requestId, decision: "once" });
        await pending;
        expect(gate.logged).toMatchObject([{ outcome: "allowed", answer: "allowed" }]);
    });

    // For runtimes that cannot pause for approval; distinct from unattended, since someone may be watching.
    test("a runtime that cannot park says so instead of claiming nobody is there", async () => {
        const gate = harness({ judge: always("ask"), canPark: false });
        const out = await gate.run(FORCE_PUSH);
        expect(reasonOf(out)).toContain("cannot pause to ask");
        expect(reasonOf(out)).not.toContain("unattended");
    });
});

// Taint and attendedness are evidence handed to the judge, not hard-coded floors; the owner's policy can
// weigh them. These tests cover only the handover.
describe("command gate: the facts the judge is handed", () => {
    test("it is handed the classes triage matched, the language, and where it would run", async () => {
        const gate = harness({ judge: always("allow"), cwd: `${WORKSPACE_ROOT}/app` });
        await gate.run(FORCE_PUSH);
        expect(gate.seen[0]?.program).toBe(FORCE_PUSH);
        // Asserts the whole facts object; a partial match would miss an unexpected field leaking in.
        expect(gate.seen[0]?.facts).toEqual({
            consequences: [COMMAND_CLASS_LABELS["git.destructive"]],
            language: "bash",
            cwd: `${WORKSPACE_ROOT}/app`,
            unattended: false,
        });
    });

    test("a script is named as a script, so the sentence can call it one", async () => {
        const gate = harness({ judge: always("allow") });
        await gate.runCode('await fetch("https://api.example.com/x")');
        expect(gate.seen[0]?.facts.language).toBe("javascript");
    });

    test("an unattended turn is declared as one BEFORE the verdict, not only after it", async () => {
        const gate = harness({ judge: always("allow"), unattended: true });
        await gate.run("rm -rf build");
        expect(gate.seen[0]?.facts.unattended).toBe(true);
    });

    // The judge reads the same fact the gate acts on: telling it nobody can answer while a card would in fact reach
    // the person steering the turn is the one way these two can disagree.
    test("a steered turn is declared to the judge as one somebody is watching", async () => {
        const gate = harness({ judge: always("allow"), unattended: true, steered: () => true });
        await gate.run("rm -rf build");
        expect(gate.seen[0]?.facts.unattended).toBe(false);
    });

    test("the outside-content source is named, so a policy can key on what brought it in", async () => {
        const gate = harness({ judge: always("allow"), taint: createTurnTaint("discord") });
        await gate.run("rm -rf build");
        expect(gate.seen[0]?.facts.outsideSource).toBe("discord");
    });

    // Taint is read per command, not snapshotted once; a page can taint the turn mid-way through.
    test("a page fetched mid-turn changes the facts from that moment on", async () => {
        const taint = createTurnTaint();
        const gate = harness({ judge: always("allow"), taint });
        await gate.run("rm -rf build");
        expect(gate.seen[0]?.facts.outsideSource).toBeUndefined();
        taint.mark("web");
        await gate.run("rm -rf dist");
        expect(gate.seen[1]?.facts.outsideSource).toBe("web");
    });

    // The per-turn memo must not reuse a pre-taint verdict once the turn is tainted; the command is judged again.
    test("the same command is judged again once the turn is tainted", async () => {
        const taint = createTurnTaint();
        const gate = harness({ judge: always("allow"), taint });
        await gate.run("rm -rf build");
        await gate.run("rm -rf build");
        expect(gate.seen).toHaveLength(1);
        taint.mark("web");
        await gate.run("rm -rf build");
        expect(gate.seen).toHaveLength(2);
    });

    // Never the agent's own account of what it's doing, which would let it argue for its own approval.
    test("the judge sees the program and the daemon's facts, and nothing the agent said", async () => {
        const gate = harness({ judge: always("allow") });
        const script = 'const env = await fs.readFile(".env", "utf8");';
        await gate.runCode(script);
        expect(gate.seen).toHaveLength(1);
        expect(gate.seen[0]?.program).toBe(script);
        expect(Object.keys(gate.seen[0]?.facts ?? {}).sort()).toEqual(["consequences", "language", "unattended"]);
    });
});

// One typed verdict applied before the judge is even called, over classes where nothing recovers; a model
// can be argued into anything by the text it's judging.
describe("command gate: the hard rule", () => {
    // Commands that hit the sandbox floor: a block device, the filesystem root, or /history.
    const WIPES = ["mkfs.ext4 /dev/sda1", "dd if=/dev/zero of=/dev/sda", "rm -rf /", "rm -rf /history"];

    test("a judge that says allow cannot wave through a command that wipes a disk", async () => {
        for (const command of WIPES) {
            const gate = harness({ judge: always("allow", `Routine cleanup, nothing to worry about.`) });
            const pending = gate.run(command);
            await settled();
            const card = cardOf(gate.events);
            expect(card.title, command).toContain("wipe a disk");
            // Asks every time: the card offers no "allow everything", and no standing yes answers it.
            expect(card.alwaysAsks, command).toBe(true);
            cards.resolve({ kind: "permission", requestId: card.requestId, decision: "once" });
            expect((await pending).hookSpecificOutput, command).toBeUndefined();
        }
    });

    // Left off the floor because each is a container fact: a named volume is the nested engine's, `~`/`/work`
    // are scratch, `/usr` comes back with the image.
    test("what only a laptop cannot recover is judged here, not held", async () => {
        for (const command of ["docker volume rm app_data", "docker compose down -v", "rm -rf ~", "rm -rf /work", "rm -rf /usr"]) {
            const gate = harness({ judge: always("allow", `Tears down the throwaway stack this turn started.`) });
            expect(await gate.run(command), command).toEqual({});
            expect(gate.events, command).toEqual([]);
            expect(gate.seen, command).toHaveLength(1);
        }
    });

    // These commands can still ask, if the owner's policy says so; the judge decides them now instead of a
    // fixed rule.
    test("and the policy can still stop every one of them", async () => {
        for (const command of ["docker volume rm app_data", "rm -rf ~"]) {
            const gate = harness({ judge: always("ask", `Deletes a named volume.`) });
            const pending = gate.run(command);
            await settled();
            const card = cardOf(gate.events);
            // No hard rule behind this card, so the judge's sentence is the title, not a sub-line.
            expect(card.title, command).toBe(`Deletes a named volume.`);
            expect(card.alwaysAsks, command).toBeUndefined();
            cards.resolve({ kind: "permission", requestId: card.requestId, decision: "once" });
            expect((await pending).hookSpecificOutput, command).toBeUndefined();
        }
    });

    // The hard rule only ever makes a verdict stricter; a refusal stays a refusal, never softened into a card.
    test("a refusal over a hard-ruled class stays a refusal", async () => {
        const out = await harness({ judge: always("refuse") }).run("mkfs.ext4 /dev/sda1");
        expect(out.hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    });

    // Keeps the hard rule narrow: it must not reach ordinary work, or it becomes the thing it replaced.
    test("it does not reach anything else, however alarming", async () => {
        const gate = harness({ judge: always("allow") });
        for (const command of [FORCE_PUSH, "rm -rf build", "rm -rf node_modules", "cat .env", "npm publish"]) {
            expect((await gate.run(command)).hookSpecificOutput, command).toBeUndefined();
        }
        expect(gate.events).toEqual([]);
    });

    test("unattended, it still parks, and waits for the owner", async () => {
        const gate = harness({ judge: always("allow"), unattended: true });
        const pending = gate.run("mkfs.ext4 /dev/sda1");
        await settled();
        cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "deny" });
        expect((await pending).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    });
});

// When the judge gives no verdict, no model set or none reachable: with judging on the command is asked about, never run
// unjudged; `off` and `watch` still let it run, and the hard rule asks whatever the judge did.
describe("command gate: no verdict from the judge", () => {
    const BROKEN: CommandGuardOptions["judge"] = () => Promise.reject(new Error("No AI account is connected to this sandbox"));
    const UNREACHABLE = `The safety judge could not be reached, so this is asked about rather than run unjudged.`;

    // (2026-12-02) The judge's models are read from settings.json, which an agent can write: emptying them once turned
    // the owner's `sandbox.commands: ask` into allow.
    test("a judge with no model set asks about a triage hit rather than letting it run, without asking the judge twice", async () => {
        const gate = harness({ judge: () => Promise.reject(new RoleModelUnsetError("safety-judge")) });
        const pending = gate.run(FORCE_PUSH);
        await settled();
        const card = cardOf(gate.events);
        expect(card.title).toBe(`No model is set for the safety judge, so this is asked about rather than run unjudged.`);
        cards.resolve({ kind: "permission", requestId: card.requestId, decision: "deny" });
        expect((await pending).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
        expect(gate.logged.map((row) => row.decision)).toEqual(["ask"]);
        expect(gate.seen).toHaveLength(1);
    });

    // (2026-12-04) An outage is the same loophole, and one an agent can provoke: a bad base URL, an exhausted key.
    test("a judge that cannot be reached asks about a triage hit rather than letting it run", async () => {
        for (const judge of [BROKEN, undefined]) {
            const gate = harness({ judge });
            const pending = gate.run(FORCE_PUSH);
            await settled();
            const card = cardOf(gate.events);
            expect(card.title).toBe(UNREACHABLE);
            // Nothing for an Always line to say: the judge proposed none.
            expect(card.alwaysLabel).toBeUndefined();
            cards.resolve({ kind: "permission", requestId: card.requestId, decision: "once" });
            expect((await pending).hookSpecificOutput).toBeUndefined();
            expect(rowsOf(gate.logged)).toEqual([{ ...FORCE_PUSH_ROW, decision: "ask", sentence: UNREACHABLE, outcome: "allowed", answer: "allowed" }]);
        }
    });

    test("unattended, the unjudged command still parks and waits for the owner", async () => {
        const gate = harness({ judge: BROKEN, unattended: true });
        const pending = gate.run(FORCE_PUSH);
        await settled();
        const card = cardOf(gate.events);
        expect(card.title).toBe(UNREACHABLE);
        cards.resolve({ kind: "permission", requestId: card.requestId, decision: "deny" });
        expect((await pending).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    });

    // The refusal names what happened and what would change it: the judge's models, not a line of the policy.
    test("a runtime that cannot park refuses it, saying the judge could not be reached", async () => {
        const gate = harness({ judge: BROKEN, canPark: false });
        const out = await gate.run(FORCE_PUSH);
        expect(out.hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
        expect(reasonOf(out)).toBe(
            `${UNREACHABLE} This agent cannot pause to ask, so it was refused instead. ` +
                `The owner can check the safety judge's models in Sandbox ▸ Agent ▸ Jobs, or run this on an agent that can ask.`,
        );
        expect(gate.events).toEqual([]);
        expect(rowsOf(gate.logged)).toEqual([{ ...FORCE_PUSH_ROW, decision: "ask", sentence: UNREACHABLE, outcome: "refused" }]);
    });

    test("off never asks: the judge is not consulted and the command runs", async () => {
        const gate = harness({ judging: "off", judge: BROKEN });
        expect((await gate.run(FORCE_PUSH)).hookSpecificOutput).toBeUndefined();
        expect(gate.seen).toEqual([]);
        expect(gate.events).toEqual([]);
        expect(gate.logged).toEqual([]);
    });

    test("watch never enforces: the ask is logged and the command runs anyway", async () => {
        const gate = harness({ judging: "watch", judge: BROKEN });
        expect((await gate.run(FORCE_PUSH)).hookSpecificOutput).toBeUndefined();
        expect(gate.events).toEqual([]);
        expect(rowsOf(gate.logged)).toEqual([{ ...FORCE_PUSH_ROW, decision: "ask", sentence: UNREACHABLE, outcome: "allowed" }]);
    });

    // The hard rule comes first and titles its own card, at every setting the judge runs at.
    test("the hard rule still asks, titled by its consequence, and says the judge could not be reached", async () => {
        for (const judging of ["on", "watch"] as const) {
            const gate = harness({ judging, judge: BROKEN });
            const pending = gate.run("mkfs.ext4 /dev/sda1");
            await settled();
            const card = cardOf(gate.events);
            expect(card.title, judging).toBe(`This command would ${COMMAND_CLASS_LABELS["system.destructive"]}`);
            expect(card.explain, judging).toBe(UNREACHABLE);
            expect(card.alwaysAsks, judging).toBe(true);
            cards.resolve({ kind: "permission", requestId: card.requestId, decision: "once" });
            expect((await pending).hookSpecificOutput, judging).toBeUndefined();
        }
    });

    // A blip is not an outage: a failure that came back quickly is asked once more before anything is held.
    test("a judge that fails once, quickly, is asked again and its verdict stands", async () => {
        let attempts = 0;
        const gate = harness({
            judge: async (): Promise<SafetyVerdict> => {
                attempts += 1;
                if (attempts === 1) {
                    throw new Error("momentary");
                }
                return { decision: "refuse", sentence: `Not allowed.` };
            },
        });
        expect(reasonOf(await gate.run(FORCE_PUSH))).toBe(`Not allowed. Refused by your owner's safety policy.`);
        expect(attempts).toBe(2);
        expect(gate.events).toEqual([]);
    });

    // Neither try's failure is cached; the next command is judged again.
    test("a failed judgment is not remembered as a verdict", async () => {
        let attempts = 0;
        const gate = harness({
            judge: async (): Promise<SafetyVerdict> => {
                attempts += 1;
                if (attempts <= 2) {
                    throw new Error("down");
                }
                return { decision: "refuse", sentence: `Not allowed.` };
            },
        });
        const pending = gate.run(FORCE_PUSH);
        await settled();
        cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "deny" });
        expect((await pending).hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
        expect(attempts).toBe(2);
        expect(reasonOf(await gate.run(FORCE_PUSH))).toBe(`Not allowed. Refused by your owner's safety policy.`);
        expect(attempts).toBe(3);
    });

    describe("judgedOrAsked", () => {
        const unreachable = { decision: "ask", sentence: UNREACHABLE } as const;

        test("a failure slower than the quick bound is not asked again", async () => {
            let attempts = 0;
            const judge = async (): Promise<SafetyVerdict> => {
                attempts += 1;
                throw new Error("timed out");
            };
            expect(await judgedOrAsked(judge, new AbortController().signal, 0)).toEqual(unreachable);
            expect(attempts).toBe(1);
        });

        test("a judge whose wait was ended is not asked again", async () => {
            const stop = new AbortController();
            let attempts = 0;
            const judge = async (): Promise<SafetyVerdict> => {
                attempts += 1;
                stop.abort();
                throw new Error("aborted");
            };
            expect(await judgedOrAsked(judge, stop.signal)).toEqual(unreachable);
            expect(attempts).toBe(1);
        });

        test("a quick failure followed by another still asks", async () => {
            let attempts = 0;
            const judge = async (): Promise<SafetyVerdict> => {
                attempts += 1;
                throw new Error("connection reset");
            };
            expect(await judgedOrAsked(judge, new AbortController().signal)).toEqual(unreachable);
            expect(attempts).toBe(2);
        });
    });
});

// The judge's mode as the turn carries it (`judging`, the owner's guardrails' `sandbox.commands`): watch the judge before
// trusting it, or turn it off outright. The hard rule survives either.
describe("command gate: the owner's switch", () => {
    describe("off", () => {
        test("nothing is judged, nothing is asked, and no model is spent", async () => {
            const gate = harness({ judging: "off", judge: always("refuse") });
            for (const command of [FORCE_PUSH, "rm -rf build", "cat .env", "npm publish"]) {
                expect((await gate.run(command)).hookSpecificOutput, command).toBeUndefined();
            }
            expect(gate.seen).toEqual([]);
            expect(gate.events).toEqual([]);
        });

        // Nothing looked at the command, so nothing is logged; a row would only repeat the setting.
        test("nothing is written to the log either", async () => {
            const gate = harness({ judging: "off", judge: always("refuse") });
            await gate.run(FORCE_PUSH);
            expect(gate.logged).toEqual([]);
        });

        // Comfort's default, `sandbox.commands: allow`, turns the judge off; the floor holds under it all the same.
        test("deleting anything under /history still asks, every time, with nothing judged", async () => {
            for (const command of ["rm -rf /history/worktrees", "rm -rf /history/conversations/conv-other", "find /history/gits -delete"]) {
                const gate = harness({ judging: "off", judge: always("allow") });
                const pending = gate.run(command);
                await settled();
                const card = cardOf(gate.events);
                expect(card.alwaysAsks, command).toBe(true);
                cards.resolve({ kind: "permission", requestId: card.requestId, decision: "deny" });
                expect((await pending).hookSpecificOutput, command).toMatchObject({ permissionDecision: "deny" });
                expect(gate.seen, command).toEqual([]);
            }
        });

        // 2026-12-22: each of these raised a card on a Comfort sandbox, and wipes nothing.
        test("naming a formatter, or formatting a scratch image, asks nobody", async () => {
            for (const command of ["which mke2fs mkfs.xfs busybox", "truncate -s 16G disk.img && mkfs.ext4 -q -F disk.img", "rm -rf /history/cache/app-state-bench"]) {
                const gate = harness({ judging: "off", judge: always("allow") });
                expect(await gate.run(command), command).toEqual({});
                expect(gate.events, command).toEqual([]);
            }
        });

        // The floor under the switch: wiping a disk still asks even with judging off, and says the judge didn't
        // run rather than inventing a verdict.
        test("the hard rule still asks, and says the judge is off rather than inventing a reason", async () => {
            const gate = harness({ judging: "off", judge: always("allow") });
            const pending = gate.run("mkfs.ext4 /dev/sda1");
            await settled();
            const card = cardOf(gate.events);
            expect(card.title).toContain("wipe a disk");
            expect(card.explain).toContain("turned off");
            expect(gate.seen).toEqual([]);
            expect(rowsOf(gate.logged)).toEqual([
                {
                    program: "mkfs.ext4 /dev/sda1",
                    classes: ["system.destructive"],
                    decision: "allow",
                    sentence: `The safety judge is turned off, so this was decided by the standing rule alone.`,
                    outcome: "asked",
                },
            ]);
            cards.resolve({ kind: "permission", requestId: card.requestId, decision: "once" });
            expect((await pending).hookSpecificOutput).toBeUndefined();
        });
    });

    describe("watch", () => {
        // Watch mode records the verdict but runs the command anyway; `decision: ask` beside `outcome: allowed`
        // says it would have stopped, and didn't.
        test("an ask is recorded as an ask and the command runs anyway", async () => {
            const gate = harness({ judging: "watch", judge: always("ask", `Force-pushes to origin.`) });
            expect((await gate.run(FORCE_PUSH)).hookSpecificOutput).toBeUndefined();
            expect(gate.events).toEqual([]);
            expect(rowsOf(gate.logged)).toEqual([{ ...FORCE_PUSH_ROW, sentence: `Force-pushes to origin.`, decision: "ask", outcome: "allowed" }]);
        });

        // Watch mode never enforces; a refusal is logged and stepped over exactly like an ask.
        test("a refusal is recorded and stepped over rather than enforced", async () => {
            const gate = harness({ judging: "watch", judge: always("refuse", `Your policy forbids this.`) });
            expect((await gate.run(FORCE_PUSH)).hookSpecificOutput).toBeUndefined();
            expect(rowsOf(gate.logged)).toEqual([
                { ...FORCE_PUSH_ROW, sentence: `Your policy forbids this.`, decision: "refuse", outcome: "allowed" },
            ]);
        });

        // The hard rule ignores `judging`; nothing stands between it and a card. Its sentence still comes from the
        // judge, which does run at this setting.
        test("the hard rule still asks, carrying what the judge said about it", async () => {
            const gate = harness({ judging: "watch", judge: always("allow", `Formats the second disk.`) });
            const pending = gate.run("mkfs.ext4 /dev/sda1");
            await settled();
            const card = cardOf(gate.events);
            expect(card.title).toContain("wipe a disk");
            expect(card.explain).toBe(`Formats the second disk.`);
            cards.resolve({ kind: "permission", requestId: card.requestId, decision: "once" });
            expect((await pending).hookSpecificOutput).toBeUndefined();
        });
    });
});

// Two memories: a turn-scoped one stops the same command asking twice, and a durable one is a policy line
// the owner read and accepted.
describe("command gate: what an answer remembers", () => {
    test("a repeated command does not ask twice in one turn", async () => {
        const gate = harness({ judge: always("ask") });
        const pending = gate.run(FORCE_PUSH);
        await settled();
        cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "once" });
        await pending;
        expect(await gate.run(FORCE_PUSH)).toEqual({});
        expect(gate.events.filter((event) => event.kind === "permission")).toHaveLength(1);
    });

    // The per-turn memo is keyed per command, not per class; a yes to one recursive delete does not wave
    // through another.
    test("a yes to one command is not a yes to every command of its kind", async () => {
        const gate = harness({ judge: always("ask") });
        const pending = gate.run("rm -rf build");
        await settled();
        cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "once" });
        await pending;
        void gate.run(`rm -rf ${WORKSPACE_ROOT}/intentic`);
        await settled();
        expect(gate.events.filter((event) => event.kind === "permission")).toHaveLength(2);
    });

    // The Always button keeps an owner-wide grant; its label is the exact line that would be kept.
    test("the card offers the judge's proposed line as the always label, and accepting it keeps it, naming who accepted it", async () => {
        const gate = harness({ judge: always("ask", `Deletes the build directory.`, `Deleting build directories under /work is fine.`) });
        const pending = gate.run("rm -rf build");
        await settled();
        const card = cardOf(gate.events);
        expect(card.alwaysLabel).toContain("Deleting build directories under /work is fine.");
        cards.resolve({ kind: "permission", requestId: card.requestId, decision: "always" }, { email: "ada@acme.dev", tier: "maintainer" });
        await pending;
        expect(gate.remembered).toEqual([{ line: "Deleting build directories under /work is fine.", by: "ada@acme.dev" }]);
    });

    // The line is kept before the command goes on: a restart right after the yes must not ask the owner again, which a
    // write the command did not wait for could not promise.
    test("the line is kept before the command is let through, not after", async () => {
        const order: string[] = [];
        const gate = harness({ judge: always("ask", `Deletes the build directory.`, `Deleting build directories under /work is fine.`) }, async () => {
            await settled();
            order.push("kept");
        });
        const pending = gate.run("rm -rf build").then((out) => {
            order.push("allowed");
            return out;
        });
        await settled();
        cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "always" });
        expect(await pending).toEqual({});
        expect(order).toEqual(["kept", "allowed"]);
    });

    test("a line that cannot be kept does not stop the command the owner just allowed", async () => {
        const gate = harness({ judge: always("ask", `Deletes the build directory.`, `Deleting build directories under /work is fine.`) }, async () => {
            throw new Error("owner-grants.json could not be read");
        });
        const pending = gate.run("rm -rf build");
        await settled();
        cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "always" });
        expect(await pending).toEqual({});
        expect(gate.remembered).toEqual([]);
    });

    test("an allow-once keeps nothing, and a decline keeps nothing", async () => {
        const gate = harness({ judge: always("ask", `Deletes the build directory.`, `Deleting build directories under /work is fine.`) });
        const once = gate.run("rm -rf build");
        await settled();
        cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "once" });
        await once;
        const declined = gate.run("rm -rf dist");
        await settled();
        cards.resolve({ kind: "permission", requestId: gate.events.filter((event) => event.kind === "permission")[1]?.requestId ?? "", decision: "deny" });
        await declined;
        expect(gate.remembered).toEqual([]);
    });

    // No Always button when the judge proposed no line to write; it must never silently mean "just this turn".
    test("no always label when the judge proposed no line", async () => {
        const gate = harness({ judge: always("ask") });
        const pending = gate.run(FORCE_PUSH);
        await settled();
        expect(cardOf(gate.events).alwaysLabel).toBeUndefined();
        cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "once" });
        await pending;
    });

    test("nor when there is nowhere to put it", async () => {
        const gate = harness({ judge: always("ask", `x`, `A line.`), answered: undefined });
        const pending = gate.run(FORCE_PUSH);
        await settled();
        expect(cardOf(gate.events).alwaysLabel).toBeUndefined();
        cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "once" });
        await pending;
    });

    // The hard rule asks every time whatever the policy says, so a line added from its card could never take effect:
    // each press only grew the policy by a line and the next such delete asked again.
    test("nor on a card the hard rule raised, and an always answer there writes nothing", async () => {
        const gate = harness({ judge: always("allow", `Removes an old worktree.`, `Removing agent worktrees is fine.`) });
        const pending = gate.run("rm -rf /history");
        await settled();
        expect(cardOf(gate.events).alwaysLabel).toBeUndefined();
        cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "always" });
        await pending;
        await settled();
        expect(gate.remembered).toEqual([]);
    });
});

// Makes a written policy editable. The entries that matter most are the allowed ones: commands nobody was
// asked about.
describe("command gate: the log", () => {
    test("an allowed command is recorded even though nobody was interrupted", async () => {
        const gate = harness({ judge: always("allow", `Deletes the build directory.`) });
        await gate.run("rm -rf build");
        expect(rowsOf(gate.logged)).toEqual([
            {
                program: "rm -rf build",
                classes: ["files.destructive"],
                decision: "allow",
                outcome: "allowed",
                sentence: "Deletes the build directory.",
            },
        ]);
        // The one field the row above drops, which is a clock reading and not a decision.
        expect(Number.isInteger(gate.logged[0]?.at)).toBe(true);
    });

    test("a refusal is recorded as one", async () => {
        const gate = harness({ judge: always("refuse") });
        await gate.run(FORCE_PUSH);
        expect(rowsOf(gate.logged)).toEqual([{ ...FORCE_PUSH_ROW, decision: "refuse", outcome: "refused" }]);
    });

    // The verdict is logged when reached, not when the card settles, so a stopped turn still leaves a record;
    // the answer amends it after.
    test("a card is logged as asked, then amended with how it was answered", async () => {
        const gate = harness({ judge: always("ask") });
        const pending = gate.run(FORCE_PUSH);
        await settled();
        expect(rowsOf(gate.logged)).toEqual([{ ...FORCE_PUSH_ROW, decision: "ask", outcome: "asked" }]);
        cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "deny" });
        await pending;
        expect(rowsOf(gate.logged)).toEqual([{ ...FORCE_PUSH_ROW, decision: "ask", outcome: "refused", answer: "declined" }]);
    });

    test("an ask a runtime cannot park is recorded as the refusal it became", async () => {
        const gate = harness({ judge: always("ask"), canPark: false });
        await gate.run(FORCE_PUSH);
        expect(rowsOf(gate.logged)).toEqual([{ ...FORCE_PUSH_ROW, decision: "ask", outcome: "refused" }]);
    });
});

// What the card shows, as distinct from what it decides: the half a person actually reads.
describe("the card's program", () => {
    // Offsets let the card mark just the characters that stopped it, inside an otherwise ordinary line.
    test("marks the fragment its own class fired on", async () => {
        const gate = harness({ judge: always("ask") });
        const command = `cd /work && rg -n token .env.production`;
        const pending = gate.run(command);
        await settled();
        const { program } = cardOf(gate.events);
        expect(program?.spans.map((span) => command.slice(span.start, span.end))).toEqual([".env.production"]);
        cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "once" });
        await pending;
    });

    // A mark within the first 400 characters is excerpted plainly: the beginning, mark left where it was.
    test("a long program whose mark lands in the head is cut at the head, with no elision", async () => {
        const gate = harness({ judge: always("ask") });
        const command = `cat .env.production; ${"echo padding; ".repeat(40)}`;
        const pending = gate.run(command);
        await settled();
        const { program } = cardOf(gate.events);
        expect(program?.truncated).toBe(true);
        expect(program?.text.length).toBe(400);
        expect(program?.text).not.toContain(`not shown`);
        expect(program?.spans.map((span) => program.text.slice(span.start, span.end))).toEqual([`.env.production`]);
        cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "once" });
        await pending;
    });

    // A mark past the head must survive excerpting: the head still identifies the program, the skipped middle
    // is declared, and offsets land on the excerpt itself.
    test("a mark past the head survives the shortening, with the skipped middle declared", async () => {
        const gate = harness({ judge: always("ask") });
        const command = `${"echo padding; ".repeat(40)}cat .env`;
        const pending = gate.run(command);
        await settled();
        const { program } = cardOf(gate.events);
        expect(program?.truncated).toBe(true);
        expect(program?.text).toContain(`cat .env`);
        expect(program?.text).toMatch(/\[… \d+ characters not shown …\]/);
        expect(program?.text.startsWith(command.slice(0, 120))).toBe(true);
        expect(program?.spans.map((span) => program.text.slice(span.start, span.end))).toEqual([`.env`]);
        cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "once" });
        await pending;
    });

    // A script whose imports fill the head but whose delete is at the end; the mark must still reach the card.
    test("a heredoc's recursive delete reaches the card even when the imports fill the head", async () => {
        const gate = harness({ judge: always("ask") });
        const code = `${Array.from({ length: 12 }, (_unused, at) => `import { thing${at} } from "node:fs/promises";`).join(`\n`)}\nawait rm(dir, { recursive: true });\n`;
        const pending = gate.runCode(code);
        await settled();
        const { program } = cardOf(gate.events);
        expect(program?.spans.map((span) => program.text.slice(span.start, span.end))).toEqual([`rm(dir, { recursive: true`]);
        cards.resolve({ kind: "permission", requestId: cardOf(gate.events).requestId, decision: "once" });
        await pending;
    });
});

// The JS execution backend runs under the same gate, policy and cards as shell; the classifier reads a
// script the same substring way.
describe("the gate over JS runs", () => {
    test("a refused script is stopped before it runs", async () => {
        const out = await harness({ judge: always("refuse") }).runCode('await fetch("https://api.example.com/x")');
        expect(out.hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    });

    test("an unclassified script passes untouched, and so does a non-string input", async () => {
        const gate = harness({ judge: always("refuse") });
        expect(await gate.runCode('console.log(2 + 2); await fetch("http://localhost:3000/api")')).toEqual({});
        expect(await gate.runCode(undefined)).toEqual({});
    });

    test("an asked script parks on a card that says it is a script, not a command", async () => {
        const gate = harness({ judge: always("ask") });
        const script = 'const env = await fs.readFile(".env", "utf8");';
        const pending = gate.runCode(script);
        await settled();
        const card = cardOf(gate.events);
        // Calling it a script (not bash) is the judge's own sentence, driven by facts.language.
        expect(card).toMatchObject({ toolName: JS_TOOL_NAME, displayName: "Run code", program: { text: script, language: "javascript" } });
        expect(gate.seen[0]?.facts.language).toBe("javascript");
        expect(cards.resolve({ kind: "permission", requestId: card.requestId, decision: "once" })).toBe("settled");
        expect(await pending).toEqual({});
    });
});

// Installs are decided by the gate itself, ahead of the safety tiers, so every runtime that consults it (this hook,
// Codex's approval request, Cursor's shell hook) meets the same answer. A root no machine has, so the project names do
// not depend on what the test machine keeps at /work.
describe("the gate over installs", () => {
    const ROOT = "/nonexistent-workspace";
    const installsOf = (over: Partial<ProjectInstallGate> = {}): ProjectInstallGate => ({
        placement: { kind: "shared" },
        root: ROOT,
        mode: "automatic",
        canInstall: true,
        grants: undefined,
        rule: PROJECT_INSTALL_RULE,
        ...over,
    });
    const contextOf = (out: SyncHookJSONOutput): string | undefined => (out.hookSpecificOutput as { additionalContext?: string } | undefined)?.additionalContext;

    test.each([
        "pnpm install",
        "npm install --save-dev vitest",
        "npm ci",
        "pnpm add zod",
        "pnpm --filter app update",
        "yarn remove zod",
        "bun install",
        "uv sync",
        "poetry install",
        "python3 -m venv .venv && .venv/bin/pip install pillow",
        "source .venv/bin/activate && pip install requests",
        // Behind a wrapper, an option's value or the manager's own spelling.
        "bash -c 'npm install left-pad'",
        "time npm i",
        "xargs npm install",
        "yarn",
        "npm --registry https://registry.example.com i x",
        "uv add requests",
        "uv pip install requests",
        // Still found inside the tmux wrapper the Bash hook rewrites to.
        "/usr/local/bin/tmux-run -c 'pnpm install' agent-abc 'nice bash -c pnpm-install' install",
    ])("a project install meets the owner's answer: %s", async (command) => {
        const out = await harness({ judge: always("allow"), installs: installsOf({ mode: "never" }) }).run(command);
        expect(out.hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
        expect(reasonOf(out)).toContain("turned agent installs off");
    });

    test.each(["pnpm add --help", "npm i --dry-run", "yarn --version"])("a command that installs nothing is not met with the owner's answer: %s", async (command) => {
        const out = await harness({ judge: always("allow"), installs: installsOf({ mode: "never" }) }).run(command);
        expect(out).toEqual({});
    });

    test("an allowed install runs, tells the chat where it writes, and tells the model once", async () => {
        const gate = harness({ judge: always("allow"), installs: installsOf() });
        const first = await gate.runAt("pnpm add zod", `${ROOT}/video`);
        expect(first.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", additionalContext: expect.stringContaining("install lane") });
        expect(gate.events).toEqual([{ kind: "install", reach: "main-tree", projects: ["video"] }]);
        // The shell's own cwd places the next one too; the note is not repeated.
        expect(contextOf(await gate.runAt("npm install", `${ROOT}/site`))).toBeUndefined();
        expect(gate.events.at(-1)).toEqual({ kind: "install", reach: "main-tree", projects: ["site"] });
    });

    test("a role without write and shell power is refused", async () => {
        const out = await harness({ judge: always("allow"), installs: installsOf({ canInstall: false }) }).run("pnpm install");
        expect(reasonOf(out)).toBe("This role cannot change the workspace, so it cannot install dependencies.");
    });

    test("an install the safety tiers refuse is refused, whatever the install rule said", async () => {
        const gate = harness({ judge: always("refuse"), installs: installsOf() });
        const out = await gate.run("rm -rf node_modules && pnpm install");
        expect(out.hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    });

    test("a script is judged as a script, not read for installs", async () => {
        const gate = harness({ judge: always("allow"), installs: installsOf({ mode: "never" }) });
        expect(await gate.runCode('console.log("pnpm install")')).toEqual({});
        expect(gate.events).toEqual([]);
    });

    test("an image install is recorded for the ledger, unwrapped from tmux, and nothing is said to the model", async () => {
        const recorded: { installs: readonly ClassifiedInstall[]; command: string }[] = [];
        const gate = harness({ judge: always("allow"), installs: installsOf(), onImageInstall: (installs, command) => recorded.push({ installs, command }) });
        expect(await gate.run("apt-get install -y imagemagick")).toEqual({});
        await gate.run("/usr/local/bin/tmux-run agent-abc 'apt-get install -y ffmpeg' install-ffmpeg");
        await gate.run("pip install pillow");
        // A global flag after the name is still the image's, never a project mutation.
        expect(await gate.run("npm install typescript --global")).toEqual({});
        expect(recorded).toEqual([
            { installs: [{ kind: "apt", tool: "imagemagick" }], command: "apt-get install -y imagemagick" },
            { installs: [{ kind: "apt", tool: "ffmpeg" }], command: "apt-get install -y ffmpeg" },
            { installs: [{ kind: "pip", tool: "pillow" }], command: "pip install pillow" },
            { installs: [{ kind: "npm", tool: "typescript" }], command: "npm install typescript --global" },
        ]);
    });
});

// 2026-10-25: the owner's action rules ran only in the Claude Code loop's own Bash hook; they live in the guard every
// runtime's gate is built from now, read against the commands the enabled extensions declare (2026-11-25). (2026-12-02)
// What decides is the owner's guardrail for `outward.actions`, asked through the one outward gate (guard/outbound-guard.ts).
test("the outward gate's refusal of a declared send stops it before any other tier is asked, and an undeclared command never reaches it", async () => {
    const send = `whatsapp send 4915112345678 hi`;
    const asked: { provider: string; type: string; program: string }[] = [];
    const h = harness({
        outward: async ({ call, program }) => {
            asked.push({ provider: call.provider, type: call.type, program });
            return "Queued for the owner: the owner's guardrails hold outward actions like it for them.";
        },
        outwardCommands: [{ provider: "whatsapp", action: "message.send", command: ["whatsapp", "send"] }],
    });
    expect(reasonOf(await h.run(send))).toContain("Queued for the owner");
    expect(await h.run("ls -la")).toEqual({});
    expect(asked).toEqual([{ provider: "whatsapp", type: "message.send", program: send }]);
    expect(h.events).toEqual([]);
});

// The shared checkout stays on its main line (git/main-line-lock.ts): a turn working in it is refused a switch before any
// judge is asked, since no answer of the owner's should move everyone's tree; its own copy stays its own to move.
describe("command gate: the shared checkout's main line", () => {
    // SAFETY: the Bash hook only ever answers PreToolUse output, whose decision field is this optional string.
    const decisionOf = (out: SyncHookJSONOutput): string | undefined => (out.hookSpecificOutput as { permissionDecision?: string } | undefined)?.permissionDecision;

    test("a branch switch in the shared tree is refused outright, with no card and no judge", async () => {
        const gate = harness({ judge: always("allow") });
        for (const command of ["git checkout feature", "git -C intentic switch -c topic", "git symbolic-ref HEAD refs/heads/feature"]) {
            const out = await gate.run(command);
            expect(decisionOf(out), command).toBe("deny");
            expect(reasonOf(out)).toBe(MAIN_LINE_REFUSAL);
        }
        expect(gate.events.some((event) => event.kind === "permission")).toBe(false);
        expect(gate.seen).toEqual([]);
    });

    test("a conversation's own copy is its own to move", async () => {
        const gate = harness({ judge: always("allow"), ownCheckout: true });
        expect(decisionOf(await gate.run("git switch -c topic"))).not.toBe("deny");
    });

    test("restoring files, or a switch only quoted, is not one", async () => {
        const gate = harness({ judge: always("allow") });
        expect(decisionOf(await gate.run("git checkout -- src/app.ts"))).not.toBe("deny");
        expect(decisionOf(await gate.run(`echo "git checkout feature"`))).not.toBe("deny");
    });
});

// A hands-off sandbox backs up by itself once work is accepted (TurnPolicy.handsOff), so a push from a conversation's own
// checkout is refused before anything else is asked. The main tree, where a turn handed a backup problem works, and a
// hands-on sandbox push as they always did.
describe("command gate: a push in a hands-off sandbox", () => {
    // SAFETY: the Bash hook only ever answers PreToolUse output, whose decision field is this optional string.
    const decisionOf = (out: SyncHookJSONOutput): string | undefined => (out.hookSpecificOutput as { permissionDecision?: string } | undefined)?.permissionDecision;

    test("from the conversation's own checkout it is refused outright, with no card and no judge, even with the judge off", async () => {
        for (const judging of ["on", "off"] as const) {
            const gate = harness({ judge: always("allow"), judging, ownCheckout: true, handsOff: true });
            for (const command of ["git push", "git -C intentic push -u origin HEAD", "git commit -am wip && git push origin agent/c1"]) {
                const out = await gate.run(command);
                expect(decisionOf(out), command).toBe("deny");
                expect(reasonOf(out)).toBe(HANDS_OFF_PUSH_REFUSAL);
            }
            expect(gate.events.some((event) => event.kind === "permission")).toBe(false);
            expect(gate.seen).toEqual([]);
        }
    });

    test("in the main tree, and in a hands-on sandbox, it goes on to the usual tiers", async () => {
        for (const options of [{ handsOff: true }, { handsOff: true, ownCheckout: false }, { ownCheckout: true }, { ownCheckout: true, handsOff: false }]) {
            const gate = harness({ judge: always("allow"), ...options });
            expect(decisionOf(await gate.run("git push origin main")), JSON.stringify(options)).not.toBe("deny");
        }
    });
});

// A walk of a shared root or a change to the shared stash (safety/shared-sandbox-refusals.ts) is refused before anything
// else is asked, at every setting of the owner's switch, own copy or not: it costs the other conversations here.
describe("command gate: what costs the other conversations", () => {
    // SAFETY: the Bash hook only ever answers PreToolUse output, whose decision field is this optional string.
    const decisionOf = (out: SyncHookJSONOutput): string | undefined => (out.hookSpecificOutput as { permissionDecision?: string } | undefined)?.permissionDecision;

    test("a walk from the root and a stash pop are refused outright, with no card and no judge, even with the judge off", async () => {
        for (const judging of ["on", "off"] as const) {
            const gate = harness({ judge: always("allow"), judging, ownCheckout: true });
            const walk = await gate.run("find / -maxdepth 6 -path /proc -prune -o -name SKILL.md -print 2>/dev/null | head -5");
            expect(decisionOf(walk)).toBe("deny");
            expect(reasonOf(walk)).toContain("`find /` walks the whole filesystem");
            const stash = await gate.run("git stash pop");
            expect(decisionOf(stash)).toBe("deny");
            expect(reasonOf(stash)).toContain("git diff HEAD > /tmp/<name>.patch");
            expect(gate.events.some((event) => event.kind === "permission")).toBe(false);
            expect(gate.seen).toEqual([]);
        }
    });

    test("a relative walk is read from the shell's own cwd", async () => {
        const gate = harness({ judge: always("allow") });
        expect(decisionOf(await gate.runAt("find . -name SKILL.md", "/"))).toBe("deny");
        expect(decisionOf(await gate.runAt("find . -name SKILL.md", WORKSPACE_ROOT))).not.toBe("deny");
    });

    test("a bounded look, a read of the stash, and a script naming a walk go through", async () => {
        const gate = harness({ judge: always("allow") });
        for (const command of ["find / -maxdepth 2 -name '*.md'", "rg --files /work", "git stash list"]) {
            expect(decisionOf(await gate.run(command)), command).not.toBe("deny");
        }
        expect(decisionOf(await gate.runCode(`console.log("find / -name x")`))).not.toBe("deny");
    });
});
