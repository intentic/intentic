import { COMMAND_CLASS_LABELS, matchCommand } from "@intentic/sandbox-contract/policy/command-classes";
import type { CommandClass, CommandLocus } from "@intentic/sandbox-contract/schemas/command-admission";
import { type CommandJudgeMode, hardRuleClasses, type SafetyVerdict } from "@intentic/sandbox-contract/policy/safety-policy";
import { DeviceScopesSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import type { ProgramKind, ProgramReading } from "@intentic/sandbox-contract/policy/device-programs";
import { programInCall } from "@intentic/sandbox-contract/policy/devices/device-tools";
import { roleLadder } from "@intentic/sandbox-contract/models/model-setups";
import type { Services } from "../composition.js";
import { commandRun } from "../guard/actions.js";
import { judgedOrAsked } from "../guard/command-guard.js";
import type { GuardrailDecision, GuardrailUseCase } from "@intentic/sandbox-contract/schemas/guardrails";
import { askPerson, type Decided, type Judged, type Question } from "../guard/ask-person.js";
import { callWords } from "../guard/ask-words.js";
import { clip } from "../guard/queue/queued-asks.js";
import type { QueuedCall as ShownCall } from "@intentic/sandbox-contract/schemas/needs";
import { QUEUED_IN_MAX, QUEUED_WHERE_MAX } from "@intentic/sandbox-contract/schemas/queued-need";
import { opt } from "../opt.js";
import { guard } from "../guard/guard.js";
import { excerptProgram } from "../safety/safety-log.js";
import { conversationTaintSource, conversationUnattended } from "../guard/turn-taint.js";
import { guardrailSourceWords, judgeModeOf } from "../guardrails/guardrail-gates.js";
import type { HostGuardDeps } from "./host-guard-deps.js";
import type { DeviceToolCall } from "./host-restart-guard.js";
import { ADMIN_SENTENCE, type AdminAsk, adminBarred, adminDescription } from "./admin/host-admin-ask.js";

// Applies the owner's safety policy to a command headed for their own device, before it crosses the tunnel. The daemon
// triages, judges and cards here since the machine itself can only allow or refuse, with no card to raise; this can
// only make the machine's decision stricter, never widen a scope. A card needs a live conversation, read from published
// turn state rather than the caller's word.

// How long the safety judge may take over one command before it is asked about instead.
const JUDGE_DEADLINE_MS = 10 * 60_000;

// How long one call to a device waits on its card before answering, measured from its arrival: under the minute an agent's
// MCP client gives a call before it reports "The operation timed out." on its own, which an agent read as a broken \`rm\`
// and routed around. The card itself stays up until it is answered (guard/ask-person.ts); an answer given after this is
// kept for the same call.
export const CALL_BUDGET_MS = 45_000;

// Which tools carry a program, and where in their arguments, is its row in the contract (policy/devices/device-tools.ts):
// a command for the machine's own shell, one for the shell of an attached phone (run there as `adb shell <command>`), a
// program started with arguments or an application, URL or document opened, and text typed, pasted or set into a field
// where a terminal could run it. Every other tool (files, screen, browser, sandboxes) carries no program to classify.
const RUN_COMMAND = "run_command";

// Every command here leaves the container, so locus is fixed (mirrors SANDBOX in guard/command-guard.ts).
const DEVICE: CommandLocus = "device";

// What the model reads when the daemon stops a call; a value, not an error, so the agent reports it instead of
// retrying.
export interface HostGateRefusal {
    readonly refusal: string;
}

export const refusal = (text: string): HostGateRefusal => ({ refusal: text });

// What the agent reads when the device's own "Run destructive commands" switch is off: the device would refuse the
// command whatever the owner answered, so no card is raised for a yes that cannot work.
const switchedOff = (machine: string, classes: readonly CommandClass[], typed: boolean): string =>
    `Refused: ${typed ? "typed into a terminal, this" : "this command"} would ${classes.map((commandClass) => COMMAND_CLASS_LABELS[commandClass]).join(" and ")} on "${machine}", ` +
    `and its "Run destructive commands" switch is off, so the device would refuse it even if the owner approved. ` +
    `Only the owner can turn it on, on ${machine}'s card on the Connections page. ` +
    `Do not look for another spelling that gets past it.`;

// The device's own grant, read off its capability card; undefined when no card names it (the device decides then).
export const deviceScopesOf = async (services: Pick<Services, "capabilities" | "hosts">, machine: string) => {
    const card = services.hosts.cardFor(machine);
    const capability = (await services.capabilities.list()).find((entry) => entry.kind === "device" && entry.id === card);
    if (capability === undefined) {
        return undefined;
    }
    const parsed = DeviceScopesSchema.safeParse(capability.config);
    return parsed.success ? parsed.data : undefined;
};

// One spelling per call, so no command text can read as another call's (a NUL in it as a separator): the computer, the
// administrator switch, the command, and the call as the device runs it where the gate was handed it.
const askKey = (input: Pick<HostCommandInput, "machine" | "command" | "admin" | "exact">): string =>
    JSON.stringify([input.machine, input.admin !== undefined, input.command, input.exact ?? null]);

/**
 * The program a device tool call carries, or undefined for a tool that carries none; a hostile or notification-shaped
 * payload is forwarded to the machine rather than gated, since there'd be nowhere to send a refusal (the bridge's schema
 * hands this only calls with an id). Text typed, pasted or set into a field is a program too: typing into a terminal IS
 * running a command, so it is judged the same way, by the same classifier: ordinary prose matches nothing and passes at
 * no cost, and `rm -rf ~` typed into a shell is asked about as if run_command had sent it.
 */
export const programOf = (call: DeviceToolCall): ProgramReading | undefined => programInCall(call.params.name, call.params.arguments ?? {});

// The judge's verdict and setting used, read live (no turn here to snapshot). The judge runs as the owner's guardrail for
// `sandbox.commands` says, the same answer the sandbox gate snapshots per turn (guardrails/guardrail-gates.ts); off means
// only that the daemon has no objection, the machine's scopes and the guardrail for this computer still decide.
const hostVerdict = async (
    services: Services,
    guards: HostGuardDeps,
    input: {
        readonly machine: string;
        readonly command: string;
        readonly consequences: readonly string[];
        readonly unattended: boolean;
        readonly outsideSource: string | undefined;
        // How the judge reads it: a shell command, or the plain launch of an application or document.
        readonly language: "bash" | "app launch";
    },
): Promise<{ readonly verdict: SafetyVerdict; readonly judging: CommandJudgeMode }> => {
    const [policy, settings, judgeRule] = await Promise.all([services.safetyPolicy.text(), services.sandboxSettings.get(), services.guardrails.resolve("sandbox.commands")]);
    const judging = judgeModeOf(judgeRule.rule);
    if (judging === "off") {
        return {
            judging,
            verdict: { decision: "allow", sentence: `The safety judge is turned off, so this was decided by the standing rule alone.` },
        };
    }
    const question = {
        policy,
        program: input.command,
        ladder: roleLadder(settings, `safety-judge`),
        facts: {
            consequences: input.consequences,
            unattended: input.unattended,
            language: input.language,
            machine: input.machine,
            ...(input.outsideSource === undefined ? {} : { outsideSource: input.outsideSource }),
        },
    };
    // One deadline over both tries, so a quick retry never stretches it.
    const deadline = AbortSignal.timeout(JUDGE_DEADLINE_MS);
    // A judge that gives no verdict, no model set or none reachable, asks, as the sandbox's own gate does
    // (guard/command-guard.ts): its models are in settings.json, which an agent can write, and an outage is one an agent
    // can provoke, so allowing on either turned the owner's ask into allow here too.
    const verdict = await judgedOrAsked(() => guards.judge(question, deadline), deadline);
    return { verdict, judging };
};

// How the judge reads a program: a plain launch of an application or document reads as one, so a match on a path it
// opens does not read as a script.
const languageOf = (kind: ProgramKind): "bash" | "app launch" => (kind === "app-launch" ? "app launch" : "bash");

// The tool a card names and the words it asks in, by how the call carries its program.
const toolOfKind = (kind: ProgramKind): string => (kind === "typed" ? "device" : kind === "app-launch" ? "app_start" : RUN_COMMAND);
const cardTitle = (kind: ProgramKind, machine: string): string =>
    kind === "typed" ? `Type this on ${machine}?` : kind === "app-launch" ? `Start this on ${machine}?` : `Run this on ${machine}?`;
const cardDisplayName = (kind: ProgramKind, machine: string): string =>
    kind === "typed" ? `Type on ${machine}` : kind === "app-launch" ? `Start on ${machine}` : `Run on ${machine}`;

// The judge's verdict on a command and the setting it was read under. An admin run in which nothing matched has nothing
// for the judge to read: no model is spent, and the card asks anyway.
const commandVerdict = async (
    services: Services,
    guards: HostGuardDeps,
    input: { readonly machine: string; readonly command: string; readonly conversationId: string | undefined; readonly kind: ProgramKind },
    classes: readonly CommandClass[],
): Promise<{ readonly verdict: SafetyVerdict; readonly judging: CommandJudgeMode }> => {
    if (classes.length === 0) {
        return { verdict: { decision: "ask", sentence: ADMIN_SENTENCE }, judging: "on" };
    }
    const conversationId = input.conversationId;
    return await hostVerdict(services, guards, {
        machine: input.machine,
        command: input.command,
        consequences: classes.map((commandClass) => COMMAND_CLASS_LABELS[commandClass]),
        // Told to the judge, never a refusal: whether anybody is watching the live turn right now.
        unattended: conversationId === undefined || conversationUnattended(conversationId),
        outsideSource: conversationId === undefined ? undefined : conversationTaintSource(conversationId),
        language: languageOf(input.kind),
    });
};

// Whether a card for this command asks every time, whatever stands in the conversation: the owner's hard rule matched
// (same `live` discipline as the sandbox gate: a command merely mentioning a delete does not count as one), or it runs as
// administrator. Only the auto-approve mark answers such a card by itself.
const asksEveryTime = (matches: ReturnType<typeof matchCommand>, admin: AdminAsk | undefined): boolean =>
    admin !== undefined || matches.some((match) => guard(commandRun, { commandClass: match.commandClass, locus: DEVICE, live: match.live }).effect !== "allow");

// Why an admin run cannot happen on `machine` whatever the owner says (admin/host-admin-ask.ts); undefined for any other call.
const barredAsAdmin = async (services: Services, machine: string, admin: AdminAsk | undefined): Promise<string | undefined> =>
    admin === undefined ? undefined : await adminBarred(machine, services.hostHub.state(machine).facts, async () => await deviceScopesOf(services, machine));

/* WHAT THE OWNER'S GUARDRAILS ANSWER WHERE A DEVICE CALL WOULD ASK (docs/architecture/guardrails.md). Asked only once a
   card would go up, so a command nothing holds costs nothing: `devices.commands`, or `devices.admin` for a run as
   administrator (possible at all only where the device's own `admin` switch is on: adminBarred), for this computer by its
   capability card. The floor is below every answer: wiping a disk or a home folder (`system.destructive`) asks every
   time, and the device's own scopes ("Run destructive commands" off) refused before this was reached. In a turn that took
   in outside content, a delete here (the device's hard-rule classes, what its destructive switch gates) is one of the
   risky three, answered no looser than `outside.risky`, which Comfort queues. 2026-12-02: replaces the device's
   "Run commands without asking" switch (`runUnasked`), removed the same day. */
const useCaseOf = ({ admin }: Pick<HostCommandInput, "admin">): GuardrailUseCase => (admin === undefined ? "devices.commands" : "devices.admin");

const deviceRule = (services: Pick<Services, "guardrails" | "hosts">, input: HostCommandInput, matches: ReturnType<typeof matchCommand>): GuardrailDecision => {
    const { machine, conversationId } = input;
    if (matches.some((match) => match.live && match.commandClass === "system.destructive")) {
        return { rule: "ask", source: "posture" };
    }
    const deletes = matches.some((match) => match.live && hardRuleClasses(DEVICE).has(match.commandClass));
    const tainted = conversationId !== undefined && conversationTaintSource(conversationId) !== undefined;
    return services.guardrails.rule(useCaseOf(input), { item: services.hosts.cardFor(machine), tainted, risky: deletes });
};

// What the safety log says beside the judge's sentence when the guardrails answered for the owner: which use case, and
// where its answer came from.
const unaskedWords = (input: HostCommandInput, item: string, decision: GuardrailDecision): string =>
    ` Run without asking: ${useCaseOf(input)} allows it on ${input.machine}, ${guardrailSourceWords(decision, item === input.machine ? `"${input.machine}"` : `"${input.machine}" (${item})`)}.`;

// Writes one judged device command to the safety log, with how it came out.
const recorder =
    (services: Services, at: number, entry: { readonly program: string; readonly classes: readonly CommandClass[]; readonly decision: SafetyVerdict["decision"]; readonly sentence: string; readonly machine: string }) =>
    (outcome: "allowed" | "asked" | "queued" | "refused", answer?: "allowed" | "declined"): void => {
        void services.safetyLog
            .record({ at, ...entry, classes: [...entry.classes], outcome, ...(answer === undefined ? {} : { answer }) })
            .catch((error: unknown) => services.logger.warn({ err: error, machine: entry.machine }, "safety log: a judged device command was not recorded"));
    };

// One device command as the gate is handed it.
interface HostCommandInput {
    readonly machine: string;
    readonly command: string;
    readonly conversationId: string | undefined;
    readonly kind: ProgramKind;
    // Present on run_command's `admin: true`: asked every time, whatever the judge makes of the command.
    readonly admin?: AdminAsk;
    // Where it runs, as the call named it (policy/device-programs.ts): the folder, and the environment on that computer
    // (a WSL distro, or Windows from inside one). Both the live card and a queued need show them, since a yes is kept
    // for exactly these.
    readonly cwd?: string;
    readonly in?: string;
    // The call as the device would run it (host-call-gate.ts `exactCall`): its tool and every argument but the agent's
    // case and the sandbox's grant. Part of the key a card's or a queued need's yes is kept under, so the same command
    // with another working directory, environment, phone or window is decided afresh, never run on that yes.
    readonly exact?: string;
}

// The call as a queued need shows it, and as its words are built (guard/ask-words.ts).
const deviceCall = (input: HostCommandInput): ShownCall => ({
    gate: "device-command",
    device: input.machine,
    program: input.command,
    how: input.kind,
    ...opt("admin", input.admin === undefined ? undefined : true),
    ...opt("cwd", input.cwd),
    ...opt("in", input.in),
});

const titleOf = ({ admin, kind, machine }: HostCommandInput): string => (admin === undefined ? cardTitle(kind, machine) : `Run this as administrator on ${machine}?`);

// A command the judge and the hard rule would ask about, with what the gate knows of it by then.
interface WouldAsk {
    readonly input: HostCommandInput;
    // The moment its verdict was logged at, which is the log entry the answer amends.
    readonly at: number;
    readonly matches: ReturnType<typeof matchCommand>;
    readonly verdict: SafetyVerdict;
    readonly asksAlways: boolean;
    readonly logged: Parameters<typeof recorder>[2];
}

// The question the owner answers about one command, and what deciding it leaves in the safety log.
const questionOf = (services: Services, { input, at, matches, verdict, asksAlways, logged }: WouldAsk): Question => {
    const { machine, kind, admin } = input;
    const item = services.hosts.cardFor(machine);
    // The log's row for the call, which says why nobody was asked where it was let through.
    const decided = (how: Decided): void => {
        if (how === "allowed" || how === "standing") {
            const why = how === "allowed" ? unaskedWords(input, item, deviceRule(services, input, matches)) : " Run without asking: a standing yes in this conversation allowed it.";
            recorder(services, at, { ...logged, sentence: `${verdict.sentence}${why}` })("allowed");
            return;
        }
        recorder(services, at, logged)(how === "asked" || how === "queued" ? how : "refused");
    };
    return {
        explain: verdict.sentence,
        // Card names the machine in its title: routine in a container, irreversible on somebody's actual laptop.
        card: {
            kind: "permission",
            toolName: `${machine}__${toolOfKind(kind)}`,
            title: titleOf(input),
            displayName: admin === undefined ? cardDisplayName(kind, machine) : `Run as administrator on ${machine}`,
            // No marked spans: the title already says what matters here, that it runs on the machine, not the container.
            program: {
                text: excerptProgram(input.command),
                language: "bash",
                truncated: false,
                spans: [],
                ...opt("cwd", input.cwd === undefined ? undefined : clip(input.cwd, QUEUED_WHERE_MAX)),
                ...opt("in", input.in === undefined ? undefined : clip(input.in, QUEUED_IN_MAX)),
            },
            // `explain` and not `reason`: they would be the same sentence, printed twice on one card. An admin run the judge
            // had nothing to say about carries the agent's own reason instead, said as the agent's.
            ...(admin === undefined || matches.length > 0 ? { explain: verdict.sentence } : { description: adminDescription(admin) }),
        },
        // The owner's own hard rule on their own machine: their devices hear of it even while they work elsewhere.
        insist: asksAlways,
        need: () => ({ title: titleOf(input), why: admin?.why, call: deviceCall(input), useCase: useCaseOf(input), item }),
        // The row its answer amends.
        loggedAt: at,
        decided,
    };
};

// The gate's floor on a command nothing stands for yet: the device's own switch, then the judge and the hard rule.
const judgedCommand = async (
    services: Services,
    guards: HostGuardDeps,
    input: HostCommandInput,
    call: Pick<WouldAsk, "at" | "matches" | "asksAlways">,
): Promise<Judged> => {
    const { at, matches, asksAlways } = call;
    const classes = matches.map((match) => match.commandClass);
    // What the device itself refuses without its destructive switch, the same live reading its own shell makes: asked
    // first, since a card here could only end in "Allow once" followed by the device refusing anyway.
    const gated = matches.filter((match) => match.live && hardRuleClasses(DEVICE).has(match.commandClass)).map((match) => match.commandClass);
    if (gated.length > 0 && (await deviceScopesOf(services, input.machine))?.destructive === "off") {
        return { refuse: switchedOff(input.machine, gated, input.kind === "typed") };
    }
    const { verdict, judging } = await commandVerdict(services, guards, input, classes);
    // Only "on" lets the verdict decide; "off"/"watch" just log it, and the hard rule can only tighten the result.
    const enforced = judging === "on" ? verdict.decision : "allow";
    const decision = asksAlways && enforced === "allow" ? "ask" : enforced;
    // Logs the judge's own decision, not the enforced one: an "ask" beside "allowed" means watch mode would refuse.
    const logged = { program: excerptProgram(input.command), classes, decision: verdict.decision, sentence: verdict.sentence, machine: input.machine };
    if (decision === "allow") {
        // Nothing was judged at "off", so no row is written: it would only repeat the setting back to the log.
        if (judging !== "off") {
            recorder(services, at, logged)("allowed");
        }
        return { run: true };
    }
    if (decision === "refuse") {
        recorder(services, at, logged)("refused");
        return { refuse: `Refused: ${verdict.sentence} Your owner's safety policy does not allow this on "${input.machine}".` };
    }
    return questionOf(services, { input, verdict, logged, ...call });
};

// Judges one command headed for `machine`; undefined forwards it, a refusal answers the agent and never touches the
// tunnel. A call with no live turn is judged all the same, and refused where somebody would have to be asked.
export const judgeHostCommand = async (
    services: Services,
    guards: HostGuardDeps,
    input: HostCommandInput,
    budgetMs: number = CALL_BUDGET_MS,
): Promise<HostGateRefusal | undefined> => {
    const at = Date.now();
    const { admin, conversationId } = input;
    const barred = await barredAsAdmin(services, input.machine, admin);
    if (barred !== undefined) {
        return refusal(barred);
    }
    // At `device` locus, paths mean the owner's machine, not an image: /usr, /etc, a Docker volume are real here.
    const matches = matchCommand(input.command, { locus: DEVICE });
    // Tier 1: nothing matched, so nothing to judge and no model spent; most commands land here. An admin run is asked
    // about all the same.
    if (matches.length === 0 && admin === undefined) {
        return undefined;
    }
    const asksAlways = asksEveryTime(matches, admin);
    const asked = await askPerson(guards.asks, {
        gate: "device-command",
        conversationId,
        onlyNamed: true,
        key: askKey(input),
        words: callWords(deviceCall(input)),
        // Only the auto-approve mark reaches one that asks every time.
        standing: asksAlways ? "mark" : "any",
        wait: { budgetMs, arrivedAt: at },
        rule: () => deviceRule(services, input, matches),
        judge: () => judgedCommand(services, guards, input, { at, matches, asksAlways }),
    });
    return asked.yes ? undefined : refusal(asked.text);
};
