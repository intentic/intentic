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
import { HANDS_OFF_PUSH_REFUSAL } from "../safety/shared-sandbox-hazards.js";
import { createTurnTaint, NO_TAINT } from "./turn-taint.js";
import type { ClassifiedInstall } from "../environment/runtime-installs.js";
import { PROJECT_INSTALL_RULE, type ProjectInstallGate } from "../agent/providers/project-installs.js";
import { parkedCards } from "../conversations/actor/parked-cards.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { outcomeOf, permissionAnswered } from "../conversations/asks/ask-calls.js";
import { unstubbed } from "@intentic/testing";

// The command gate through Claude Code's PreToolUse hooks, with a card drawn in the turn's own stream: what each tier
// decides, what the card says, what reaches the judge and the log. A card kept as a need is command-cards.test.ts's.

const cards = parkedCards(memoryFleet().conversations);

const FORCE_PUSH = "git push --force origin main";
const MKFS = "mkfs.ext4 /dev/sda1";

type Card = Extract<AgentEvent, { kind: "permission" }>;
interface Call {
    readonly command?: unknown;
    // A JS run instead of a shell command.
    readonly code?: string;
    // The shell's own cwd, as Claude Code's hook input names it.
    readonly cwd?: string;
}

// One turn's gate: a per-turn yes and the judge's memo carry across its calls. `keep` stands in for the owner's grants.
const harness = (options: Partial<CommandGuardOptions> = {}, keep: () => Promise<void> = async () => undefined) => {
    const events: AgentEvent[] = [];
    // What the gate wrote to the safety log, verdicts nobody saw included.
    const logged: SafetyLogEntry[] = [];
    const seen: { program: string; facts: JudgeFacts }[] = [];
    const remembered: { readonly line: string; readonly by: string | undefined }[] = [];
    const controller = new AbortController();
    const { judge } = options;
    const services = unstubbed<Parameters<typeof permissionAnswered>[0]>("services", {
        safetyLog: unstubbed("safetyLog", { answered: async (at, answer, outcome) => void Object.assign(logged.find((row) => row.at === at) ?? {}, { answer, outcome }) }),
        grants: unstubbed("grants", {
            give: async (yes) => {
                await keep();
                remembered.push({ line: yes.kind === "command-policy" ? yes.what : yes.kind, by: yes.by });
                return true;
            },
        }),
        logger: unstubbed("logger", { warn: () => undefined }),
    });
    const matchers = commandGateHooks({
        cards,
        policy: DEFAULT_SAFETY_POLICY,
        judging: "on",
        unattended: false,
        push: (event) => events.push(event),
        signal: controller.signal,
        taint: NO_TAINT,
        log: (entry) => logged.push(entry),
        answered: (question, answer, by) => permissionAnswered(services, question, outcomeOf(answer, by), undefined),
        ...options,
        ...(judge === undefined
            ? {}
            : {
                  judge: async (program: string, facts: JudgeFacts, signal: AbortSignal) => {
                      seen.push({ program, facts });
                      return judge(program, facts, signal);
                  },
              }),
    }).PreToolUse;
    const raised = (): Card[] => events.filter((event) => event.kind === "permission");
    const run = async (call: Call): Promise<{ readonly allowed: boolean; readonly reason: string; readonly context: string | undefined }> => {
        const tool = call.code === undefined ? "Bash" : JS_TOOL_NAME;
        const hook = matchers?.find((matcher) => matcher.matcher === tool)?.hooks[0] as unknown as (input: unknown, id: undefined, context: { signal: AbortSignal }) => Promise<SyncHookJSONOutput>;
        const { cwd, ...input } = call;
        const out = await hook({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, cwd }, undefined, { signal: controller.signal });
        // SAFETY: the hook only ever answers PreToolUse output, whose fields are these optional strings.
        const said = (out.hookSpecificOutput ?? {}) as { permissionDecision?: string; permissionDecisionReason?: string; additionalContext?: string };
        return { allowed: said.permissionDecision !== "deny", reason: said.permissionDecisionReason ?? "", context: said.additionalContext };
    };
    return {
        events,
        logged,
        seen,
        remembered,
        raised,
        run,
        abort: () => controller.abort(),
        // Runs one call and answers the card it raises, if any.
        play: async (call: Call | string, decision: "once" | "always" | "deny" = "once", feedback?: string) => {
            const before = raised().length;
            const pending = run(typeof call === "string" ? { command: call } : call);
            await settled();
            const card = raised()[before];
            if (card !== undefined) {
                cards.resolve({ kind: "permission", requestId: card.requestId, decision, ...(feedback === undefined ? {} : { feedback }) }, { email: "ada@acme.dev", tier: "maintainer" });
            }
            return { ...(await pending), card };
        },
    };
};

// Lets a call reach its card, or its end.
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const always =
    (decision: SafetyVerdict["decision"], sentence = "It does the thing.", policyLine?: string): CommandGuardOptions["judge"] =>
    async () => ({ decision, sentence, ...(policyLine === undefined ? {} : { policyLine }) });
const BROKEN: CommandGuardOptions["judge"] = () => Promise.reject(new Error("No AI account is connected to this sandbox"));
const UNSET: CommandGuardOptions["judge"] = () => Promise.reject(new RoleModelUnsetError("safety-judge"));
const UNREACHABLE = "The safety judge could not be reached, so this is asked about rather than run unjudged.";
const NO_MODEL = "No model is set for the safety judge, so this is asked about rather than run unjudged.";
const WIPE = "This command would wipe a disk";
const ROOT_GONE = "This command would delete /";

// Each tier's outcome for one command: whether it ran (its card, where one went up, answered with a yes), the card's title,
// whether that card asks every time, and the log's row as decision, outcome and answer.
interface Decided {
    readonly allowed: boolean;
    readonly title?: string;
    readonly hard?: true;
    readonly explain?: string;
    readonly log?: readonly [SafetyLogEntry["decision"], SafetyLogEntry["outcome"], SafetyLogEntry["answer"]?];
}
const RAN_ON_A_YES = ["ask", "allowed", "allowed"] as const;

test.each<[string, Partial<CommandGuardOptions>, string, Decided]>([
    ["nothing triage matches: no judge, no row", { judge: always("refuse") }, "pnpm test", { allowed: true }],
    ["an allow", { judge: always("allow") }, FORCE_PUSH, { allowed: true, log: ["allow", "allowed"] }],
    ["a dangerous command only quoted, which the hard rule leaves to the judge", { judge: always("allow") }, `echo "rm -rf /" >> notes.md`, { allowed: true, log: ["allow", "allowed"] }],
    ["a refusal", { judge: always("refuse") }, FORCE_PUSH, { allowed: false, log: ["refuse", "refused"] }],
    ["an ask, titled by the judge's sentence", { judge: always("ask") }, FORCE_PUSH, { allowed: true, title: "It does the thing.", log: RAN_ON_A_YES }],
    // Nobody watching is not a reason to refuse: the card waits for the owner.
    ["an ask nobody is watching", { judge: always("ask"), unattended: true }, FORCE_PUSH, { allowed: true, title: "It does the thing.", log: RAN_ON_A_YES }],
    ["an ask on a runtime that cannot park", { judge: always("ask"), canPark: false }, FORCE_PUSH, { allowed: false, log: ["ask", "refused"] }],
    // (2026-12-02) Emptying the judge's models in settings.json, which an agent can write, once turned ask into allow;
    // (2026-12-04) an outage is the same loophole, and one an agent can provoke.
    ["a judge with no model set", { judge: UNSET }, FORCE_PUSH, { allowed: true, title: NO_MODEL, log: RAN_ON_A_YES }],
    ["a judge that cannot be reached", { judge: BROKEN }, FORCE_PUSH, { allowed: true, title: UNREACHABLE, log: RAN_ON_A_YES }],
    ["no judge at all", {}, FORCE_PUSH, { allowed: true, title: UNREACHABLE, log: RAN_ON_A_YES }],
    // The owner's switch.
    ["the judge off", { judging: "off", judge: always("refuse") }, FORCE_PUSH, { allowed: true }],
    ["the judge watched, refusing", { judging: "watch", judge: always("refuse") }, FORCE_PUSH, { allowed: true, log: ["refuse", "allowed"] }],
    ["the judge watched, unreachable", { judging: "watch", judge: BROKEN }, FORCE_PUSH, { allowed: true, log: ["ask", "allowed"] }],
    // The hard rule: what nothing here undoes is asked about whatever the judge says or whether it runs.
    ["a disk wiped, whatever the judge allows", { judge: always("allow") }, MKFS, { allowed: true, title: WIPE, hard: true, explain: "It does the thing.", log: ["allow", "allowed", "allowed"] }],
    ["the root removed", { judge: always("allow") }, "rm -rf /", { allowed: true, title: ROOT_GONE, hard: true, explain: "It does the thing.", log: ["allow", "allowed", "allowed"] }],
    ["the root removed by a shell reading it on stdin", { judge: always("allow") }, "cat <<'EOF' | bash\nrm -rf /\nEOF", { allowed: true, title: ROOT_GONE, hard: true, explain: "It does the thing.", log: ["allow", "allowed", "allowed"] }],
    ["a disk wiped, refused by the judge", { judge: always("refuse") }, MKFS, { allowed: false, log: ["refuse", "refused"] }],
    ["a disk wiped, the judge watched and unreachable", { judging: "watch", judge: BROKEN }, MKFS, { allowed: true, title: WIPE, hard: true, explain: UNREACHABLE, log: RAN_ON_A_YES }],
    [
        "another conversation's history removed, the judge off",
        { judging: "off", judge: always("allow") },
        "rm -rf /history/conversations/conv-other",
        { allowed: true, title: "This command would delete /history/conversations/conv-other", hard: true, explain: "The safety judge is turned off, so this was decided by the standing rule alone.", log: ["allow", "allowed", "allowed"] },
    ],
    // What comes back with the container, or is only named, is the judge's: 2026-12-22, each raised a card under Comfort.
    ["a volume the nested engine holds", { judge: always("allow") }, "docker compose down -v", { allowed: true, log: ["allow", "allowed"] }],
    ["a scratch image formatted, the judge off", { judging: "off" }, "truncate -s 16G disk.img && mkfs.ext4 -q -F disk.img", { allowed: true }],
])("%s", async (_what, options, command, expected) => {
    const gate = harness(options);
    const { allowed, card } = await gate.play(command);
    const [row] = gate.logged;
    const log = row === undefined ? undefined : [row.decision, row.outcome, row.answer].slice(0, expected.log?.length);
    expect<unknown>({ allowed, title: card?.title, hard: card?.alwaysAsks, explain: card?.explain, log }).toEqual({ title: undefined, hard: undefined, explain: undefined, log: undefined, ...expected });
    expect(gate.logged).toHaveLength(expected.log === undefined ? 0 : 1);
});

test("a refusal hands the model the judge's own sentence, and one that could not be asked says what the owner can change", async () => {
    expect((await harness({ judge: always("refuse", "Force-pushes to a shared branch.") }).play(FORCE_PUSH)).reason).toBe("Force-pushes to a shared branch. Refused by your owner's safety policy.");
    expect((await harness({ judge: BROKEN, canPark: false }).play(FORCE_PUSH)).reason).toBe(
        `${UNREACHABLE} This agent cannot pause to ask, so it was refused instead. ` +
            "The owner can check the safety judge's models in Sandbox ▸ Agent ▸ Jobs, or run this on an agent that can ask.",
    );
    expect((await harness({ judge: always("ask"), canPark: false }).play(FORCE_PUSH)).reason).toContain("The owner can change their safety policy");
});

test("a no refuses the command with the owner's note, and amends the row it was logged under", async () => {
    const gate = harness({ judge: always("ask") });
    const { allowed, reason } = await gate.play("rm -rf build", "deny", "Use `pnpm clean` instead.");
    expect(allowed).toBe(false);
    expect(reason).toContain("Their note: Use `pnpm clean` instead.");
    expect(gate.logged).toEqual([
        { at: expect.any(Number), program: "rm -rf build", classes: ["files.destructive"], sentence: "It does the thing.", decision: "ask", outcome: "refused", answer: "declined" },
    ]);
    // Every card owes the stream its resolution frame.
    expect(gate.events.map((event) => event.kind)).toEqual(["permission", "resolved"]);
});

test("a stopped turn settles its card as a refusal, and the row stays as asked", async () => {
    const gate = harness({ judge: always("ask"), unattended: true });
    const pending = gate.run({ command: FORCE_PUSH });
    await settled();
    expect(gate.logged).toMatchObject([{ decision: "ask", outcome: "asked" }]);
    gate.abort();
    expect((await pending).allowed).toBe(false);
});

describe("what the judge is told", () => {
    // The whole object: the agent's own account of what it is doing must never reach the judge.
    test("the program and the daemon's facts, and nothing the agent said", async () => {
        const gate = harness({ judge: always("allow"), cwd: `${WORKSPACE_ROOT}/app`, unattended: true, taint: createTurnTaint("discord") });
        await gate.play(FORCE_PUSH);
        const code = 'await fetch("https://api.example.com/x")';
        await gate.play({ code });
        const facts = { cwd: `${WORKSPACE_ROOT}/app`, unattended: true, outsideSource: "discord" };
        expect(gate.seen).toEqual([
            { program: FORCE_PUSH, facts: { ...facts, consequences: [COMMAND_CLASS_LABELS["git.destructive"]], language: "bash" } },
            { program: code, facts: { ...facts, consequences: [COMMAND_CLASS_LABELS["network.outbound"]], language: "javascript" } },
        ]);
    });

    // A `cd` moves the shell, never a script: the backend always starts in the turn's own folder.
    test("the folder the command runs in, not the turn's, and a script the turn's whatever the shell did", async () => {
        const gate = harness({ judge: always("allow"), cwd: "/srv/a" });
        const code = 'await fetch("https://api.example.com/x")';
        for (const call of [{ command: "npm publish", cwd: "/srv/b" }, { command: "npm publish", cwd: "../c/" }, { command: "npm publish" }, { code, cwd: "/srv/b" }]) {
            await gate.play(call);
        }
        expect(gate.seen.map(({ facts }) => facts.cwd)).toEqual(["/srv/b", "/srv/c", "/srv/a", "/srv/a"]);
    });

    // Telling it nobody can answer while a card would reach the person steering is how the two could disagree.
    test("an unattended turn somebody has steered is one somebody is watching", async () => {
        const gate = harness({ judge: always("allow"), unattended: true, steered: () => true });
        await gate.play("rm -rf build");
        expect(gate.seen[0]?.facts.unattended).toBe(false);
    });

    test("a page fetched mid-turn has the same command judged again, with the source named", async () => {
        const taint = createTurnTaint();
        const gate = harness({ judge: always("allow"), taint });
        await gate.play("rm -rf build");
        await gate.play("rm -rf build");
        expect(gate.seen).toHaveLength(1);
        taint.mark("web");
        await gate.play("rm -rf build");
        expect(gate.seen.map(({ facts }) => facts.outsideSource)).toEqual([undefined, "web"]);
    });
});

// A blip is not an outage: a failure that came back quickly is asked once more before anything is held.
test.each<[string, { readonly failures: number; readonly quickMs?: number; readonly stopped?: true }, number, SafetyVerdict]>([
    ["a quick failure is asked again, and its verdict stands", { failures: 1 }, 2, { decision: "refuse", sentence: "No." }],
    ["a quick failure followed by another asks a person", { failures: 2 }, 2, { decision: "ask", sentence: UNREACHABLE }],
    ["a slow failure is not asked again", { failures: 1, quickMs: 0 }, 1, { decision: "ask", sentence: UNREACHABLE }],
    ["a judge whose wait was ended is not asked again", { failures: 1, stopped: true }, 1, { decision: "ask", sentence: UNREACHABLE }],
])("%s", async (_what, { failures, quickMs, stopped }, attempts, verdict) => {
    const stop = new AbortController();
    let asked = 0;
    const judge = async (): Promise<SafetyVerdict> => {
        asked += 1;
        if (stopped) {
            stop.abort();
        }
        if (asked <= failures) {
            throw new Error("connection reset");
        }
        return { decision: "refuse", sentence: "No." };
    };
    expect(await judgedOrAsked(judge, stop.signal, quickMs)).toEqual(verdict);
    expect(asked).toBe(attempts);
});

describe("what an answer leaves behind", () => {
    const LINE = "Deleting build directories under /work is fine.";
    const PROPOSES = always("ask", "Deletes the build directory.", LINE);

    test("a yes stands for the same command for the rest of the turn, and for no other of its kind", async () => {
        const gate = harness({ judge: always("ask") });
        await gate.play("rm -rf build");
        expect((await gate.play("rm -rf build")).card).toBeUndefined();
        expect((await gate.play(`rm -rf ${WORKSPACE_ROOT}/intentic`)).card).not.toBeUndefined();
    });

    // 2026-12-29: a yes was kept by the text alone, so `npm publish` allowed in one package published another unasked.
    test("a yes is for the folder it was given in, however that folder is spelled, and its card names it", async () => {
        const gate = harness({ judge: always("ask"), cwd: "/srv/a" });
        const card = async (cwd?: string) => (await gate.play({ command: "npm publish", ...(cwd === undefined ? {} : { cwd }) })).card?.program?.cwd;
        expect(await card()).toBe("/srv/a");
        expect([await card("/srv/a"), await card("/srv/a/"), await card(".")]).toEqual([undefined, undefined, undefined]);
        expect(await card("/srv/b")).toBe("/srv/b");
        expect(await card("../b")).toBeUndefined();
        expect(gate.raised()).toHaveLength(2);
        // The first run of a command that goes there itself leaves the shell there: running it again is no other command.
        const deploy = "cd /srv/b && npm publish";
        expect((await gate.play({ command: deploy, cwd: "/srv/a" })).card?.program?.cwd).toBe("/srv/b");
        expect((await gate.play({ command: deploy, cwd: "/srv/b" })).card).toBeUndefined();
    });

    test("a script's yes stands wherever the shell has gone since", async () => {
        const gate = harness({ judge: always("ask"), cwd: "/srv/a" });
        const code = 'await fetch("https://api.example.com/x")';
        expect((await gate.play({ code, cwd: "/srv/a" })).card?.program?.cwd).toBe("/srv/a");
        expect((await gate.play({ code, cwd: "/srv/b" })).card).toBeUndefined();
    });

    // A restart right after the yes must not ask the owner again.
    test("Always keeps the exact line it was labelled with, naming who accepted it, before the command goes on", async () => {
        let kept = false;
        const gate = harness({ judge: PROPOSES }, async () => {
            await settled();
            kept = true;
        });
        const { allowed, card } = await gate.play("rm -rf build", "always");
        expect(kept && allowed).toBe(true);
        expect(card?.alwaysLabel).toBe(`Always: ${LINE}`);
        expect(gate.remembered).toEqual([{ line: LINE, by: "ada@acme.dev" }]);
        await gate.play("rm -rf dist", "once");
        await gate.play("rm -rf out", "deny");
        expect(gate.remembered).toHaveLength(1);
    });

    test("a line that cannot be kept does not stop the command the owner just allowed", async () => {
        const failing = harness({ judge: PROPOSES }, () => Promise.reject(new Error("grants.json could not be read")));
        expect((await failing.play("rm -rf build", "always")).allowed).toBe(true);
    });

    // Always must never silently mean "just this turn", nor write a line the hard rule would not follow.
    test.each<[string, Partial<CommandGuardOptions>, string]>([
        ["the judge proposed no line", { judge: always("ask") }, FORCE_PUSH],
        ["there is nowhere to keep it", { judge: PROPOSES, answered: undefined }, "rm -rf build"],
        ["the hard rule raised the card", { judge: PROPOSES }, "rm -rf /history"],
    ])("no Always where %s, and an always answer there keeps nothing", async (_why, options, command) => {
        const gate = harness(options);
        expect((await gate.play(command, "always")).card?.alwaysLabel).toBeUndefined();
        expect(gate.remembered).toEqual([]);
    });
});

describe("the card's program", () => {
    test.each<[string, string, { readonly truncated: boolean; readonly marked: readonly string[]; readonly elided: boolean }]>([
        ["every fragment that matched is marked", "rm -rf /tmp/repro/state && npm publish", { truncated: false, marked: ["rm -rf /tmp/repro/state", "npm publish"], elided: false }],
        ["a mark in the head: cut after it", `cat .env.production; ${"echo padding; ".repeat(40)}`, { truncated: true, marked: [".env.production"], elided: false }],
        ["a mark past the head: the middle is skipped, and said to be", `${"echo padding; ".repeat(40)}cat .env`, { truncated: true, marked: [".env"], elided: true }],
    ])("%s", async (_what, command, expected) => {
        const { card } = await harness({ judge: always("ask") }).play(command);
        const program = card?.program;
        if (program === undefined) {
            throw new Error("the card shows no program");
        }
        expect<unknown>({ truncated: program.truncated, marked: program.spans.map((span) => program.text.slice(span.start, span.end)), elided: / characters not shown /.test(program.text) }).toEqual(expected);
        expect(program.text.startsWith(command.slice(0, 120))).toBe(true);
    });
});

test("a JS run meets the same gate, on a card that calls it code, and an input that is no string passes untouched", async () => {
    const code = 'const env = await fs.readFile(".env", "utf8");';
    expect((await harness({ judge: always("refuse") }).play({ code })).allowed).toBe(false);
    expect((await harness({ judge: always("ask") }).play({ code })).card).toMatchObject({ toolName: JS_TOOL_NAME, displayName: "Run code", program: { text: code, language: "javascript" } });
    expect((await harness({ judge: always("refuse") }).play({ command: undefined })).allowed).toBe(true);
});

// Decided by the gate itself, ahead of the safety tiers, so every runtime that consults it meets the same answer. Which
// commands install is agent/providers/tests/agent-installs.test.ts's. A root no machine has, so the project names do not
// depend on what is at /work.
describe("installs", () => {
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

    test("a project install meets the owner's answer and the role's, bare or in the tmux wrapper, and a script naming one does not", async () => {
        const off = harness({ judge: always("allow"), installs: installsOf({ mode: "never" }) });
        for (const command of ["pnpm add zod", "/usr/local/bin/tmux-run -c 'pnpm install' agent-abc 'nice bash -c pnpm-install' install"]) {
            expect((await off.play(command)).reason, command).toContain("turned agent installs off");
        }
        expect((await off.play({ code: 'console.log("pnpm install")' })).allowed).toBe(true);
        expect((await harness({ installs: installsOf({ canInstall: false }) }).play("pnpm install")).reason).toContain("This role cannot change the workspace");
    });

    test("an allowed install tells the chat where it writes and the model once, and is still judged", async () => {
        const gate = harness({ judge: always("refuse"), installs: installsOf() });
        expect((await gate.play({ command: "pnpm add zod", cwd: `${ROOT}/video` })).context).toContain("install lane");
        expect(gate.events).toEqual([{ kind: "install", reach: "main-tree", projects: ["video"] }]);
        expect((await gate.play({ command: "npm install", cwd: `${ROOT}/site` })).context).toBeUndefined();
        expect(gate.events.at(-1)).toEqual({ kind: "install", reach: "main-tree", projects: ["site"] });
        expect((await gate.play("rm -rf node_modules && pnpm install")).allowed).toBe(false);
    });

    test("an image install is recorded for the ledger, unwrapped from tmux, and nothing is said to the model", async () => {
        const recorded: { installs: readonly ClassifiedInstall[]; command: string }[] = [];
        const gate = harness({ installs: installsOf(), onImageInstall: (installs, command) => recorded.push({ installs, command }) });
        expect(await gate.play("/usr/local/bin/tmux-run agent-abc 'apt-get install -y ffmpeg' install-ffmpeg")).toMatchObject({ allowed: true, context: undefined });
        expect(recorded).toEqual([{ installs: [{ kind: "apt", tool: "ffmpeg" }], command: "apt-get install -y ffmpeg" }]);
    });
});

// 2026-10-25: the owner's action rules ran only in the Claude Code loop's own Bash hook; they live in the guard every
// runtime's gate is built from.
test("the outward gate's refusal of a declared send stops it before any other tier is asked, and an undeclared command never reaches it", async () => {
    const send = "whatsapp send 4915112345678 hi";
    const asked: string[] = [];
    const gate = harness({
        outward: async ({ call, program }) => {
            asked.push(`${call.provider} ${call.type}: ${program}`);
            return "Queued for the owner.";
        },
        outwardCommands: [{ provider: "whatsapp", action: "message.send", command: ["whatsapp", "send"] }],
    });
    expect(await gate.play(send)).toMatchObject({ allowed: false, reason: "Queued for the owner." });
    expect((await gate.play("ls -la")).allowed).toBe(true);
    expect(asked).toEqual([`whatsapp message.send: ${send}`]);
});

// What costs everybody here is refused before any judge or person is asked, at every setting of the owner's switch: no
// answer should move the tree everyone shares, pop another conversation's stash or push work nobody accepted. Which
// commands count is git/main-line-guard.ts's and safety/shared-sandbox-refusals.ts's own suites'.
describe("what costs the other conversations", () => {
    const OWN = { ownCheckout: true, handsOff: true } as const;

    test.each<[string, Partial<CommandGuardOptions>, Call, string]>([
        ["a branch switch in the shared tree", {}, { command: "git -C intentic switch -c topic" }, MAIN_LINE_REFUSAL],
        ["a push from a hands-off sandbox's own checkout", OWN, { command: "git commit -am wip && git push origin agent/c1" }, HANDS_OFF_PUSH_REFUSAL],
        ["a walk from the root", OWN, { command: "find / -maxdepth 6 -name SKILL.md | head -5" }, "`find /` walks the whole filesystem"],
        ["a walk read from the shell's own cwd", {}, { command: "find . -name SKILL.md", cwd: "/" }, "walks the whole filesystem"],
        ["a stash pop", OWN, { command: "git stash pop" }, "git diff HEAD > /tmp/<name>.patch"],
    ])("%s is refused with no card and no judge", async (_what, options, call, said) => {
        for (const judging of ["on", "off"] as const) {
            const gate = harness({ judge: always("allow"), judging, ...options });
            const { allowed, reason } = await gate.play(call);
            expect(allowed, judging).toBe(false);
            expect(reason, judging).toContain(said);
            expect([gate.events, gate.seen], judging).toEqual([[], []]);
        }
    });

    test.each<[string, Partial<CommandGuardOptions>, Call]>([
        ["a switch in the conversation's own copy", { ownCheckout: true }, { command: "git switch -c topic" }],
        ["restoring files, or a switch only quoted", {}, { command: `git checkout -- src/app.ts && echo "git checkout feature"` }],
        ["a push in the main tree", { handsOff: true }, { command: "git push origin main" }],
        ["a push in a hands-on sandbox", { ownCheckout: true }, { command: "git push origin main" }],
        ["a script naming a walk", {}, { code: `console.log("find / -name x")` }],
    ])("%s goes on to the usual tiers", async (_what, options, call) => {
        expect((await harness({ judge: always("allow"), ...options }).play(call)).allowed).toBe(true);
    });
});

// A runtime that is not given its checkout at /work works in it by its /history path, where all else is kept for good.
describe("a delete under /history with the judge off", () => {
    const cwd = "/history/worktrees/bagel-pcmc/intentic";
    test.each<[what: string, options: Partial<CommandGuardOptions>, target: string, asked: boolean]>([
        ["inside the turn's own checkout runs", { cwd, ownCheckout: true }, "/history/worktrees/bagel-pcmc/intentic/_editor/web/.cache/lsp", false],
        ["inside another conversation's asks", { cwd, ownCheckout: true }, "/history/worktrees/other/intentic/dist", true],
        ["where the folder is not the turn's own asks", { cwd }, "/history/worktrees/bagel-pcmc/intentic/dist", true],
        ["from a checkout mounted at /work asks", { cwd: "/work", ownCheckout: true }, "/history/worktrees/bagel-pcmc/intentic/dist", true],
    ])("%s", async (_what, options, target, asked) => {
        const { card, allowed } = await harness({ judging: "off", ...options }).play(`rm -rf ${target}`);

        expect([card?.title, allowed]).toEqual([asked ? `This command would delete ${target}` : undefined, true]);
    });
});
