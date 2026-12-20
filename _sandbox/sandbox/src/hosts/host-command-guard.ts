import { COMMAND_CLASS_LABELS, matchCommand } from "@intentic/sandbox-contract/policy/command-classes";
import type { CommandClass, CommandLocus } from "@intentic/sandbox-contract/schemas/command-admission";
import { type CommandJudgeMode, hardRuleClasses, type SafetyVerdict } from "@intentic/sandbox-contract/policy/safety-policy";
import { DeviceScopesSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { type ProgramKind, type ProgramReading, programInCall } from "@intentic/sandbox-contract/policy/device-programs";
import { roleLadder } from "@intentic/sandbox-contract/models/model-setups";
import { raiseRequest } from "../guard/card-offers.js";
import type { LiveRun } from "../conversations/actor/conversation-holdings.js";
import type { Services } from "../composition.js";
import { commandRun } from "../guard/actions.js";
import { judgedOrAsked } from "../guard/command-guard.js";
import type { GuardrailDecision, GuardrailUseCase } from "@intentic/sandbox-contract/schemas/guardrails";
import { type HeldAnswer, createHeldAsks } from "../guard/held-asks.js";
import { wakeWords } from "../guard/held-cards.js";
import { clip, createQueuedAsks, type QueuedCall, type QueuedRaise, type QueuedStanding } from "../guard/queue/queued-asks.js";
import { callWords } from "../guard/queue/queued-words.js";
import type { QueuedCall as ShownCall } from "@intentic/sandbox-contract/schemas/needs";
import { QUEUED_IN_MAX, QUEUED_WHERE_MAX } from "@intentic/sandbox-contract/schemas/queued-need";
import { opt } from "../opt.js";
import { guard } from "../guard/guard.js";
import { excerptProgram } from "../safety/safety-log.js";
import { conversationTaintSource, conversationUnattended, taintWords } from "../guard/turn-taint.js";
import { guardrailSourceWords, judgeModeOf } from "../guardrails/guardrail-gates.js";
import type { HostGuardDeps } from "./host-guard-deps.js";
import type { DeviceToolCall } from "./host-restart-guard.js";
import { ADMIN_SENTENCE, type AdminAsk, adminBarred, adminDescription, adminStillWaiting } from "./admin/host-admin-ask.js";

// Applies the owner's safety policy to a command headed for their own device, before it crosses the tunnel. The daemon
// triages, judges and cards here since the machine itself can only allow or refuse, with no card to raise; this can
// only make the machine's decision stricter, never widen a scope. A card needs a live conversation, read from published
// turn state rather than the caller's word.

// How long the safety judge may take over one command before it is asked about instead.
const JUDGE_DEADLINE_MS = 10 * 60_000;

// How long one call waits here before answering, measured from its arrival: under the minute an agent's MCP client
// gives a call before it reports "The operation timed out." on its own, which an agent read as a broken \`rm\` and
// routed around. The card itself stays up until it is answered (guard/held-asks.ts); an answer given after this is kept
// for the same call.
const CALL_BUDGET_MS = 45_000;

// Which tools carry a program, and where in their arguments, is the contract's one table (policy/device-programs.ts):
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

const refusal = (text: string): HostGateRefusal => ({ refusal: text });

// What the agent reads when nobody answered the card: no clock ends one, so only its turn ending (or being stopped) did.
const unanswered = (machine: string): string => `The turn ended before anyone answered, so it was not run on "${machine}".`;

// What the agent reads when its card is still open as its call must answer: nothing ran, the answer is kept, and the
// way to collect it is the same call again, never a different spelling of the same work. Ending the turn is safe too:
// the turn's close holds for the card and wakes the conversation with a yes (guard/held-cards.ts), which is said here
// so an agent that stops does not tell its owner something refused the call.
const LATER =
    `The card stays up until they answer, and if they allow it you are told to make this call again, even after this turn ends. ` +
    `Nothing is broken on the device and nothing refused this.`;
const stillWaiting = (machine: string, typed: boolean, admin = false): string =>
    admin
        ? adminStillWaiting(machine, LATER)
        : typed
        ? `Still waiting for the owner: a card asks them to approve typing this on "${machine}", and nothing has been typed yet. ` +
          `Their answer is kept for this exact text: make the same call again with exactly the same text to wait for it. ${LATER} ` +
          `Do not type a different command to do the same thing.`
        : `Still waiting for the owner: a card asks them to approve running this on "${machine}", and it has not run yet. ` +
          `Their answer is kept for this exact command: make the same call again, with exactly the same command, to wait for it. ${LATER} ` +
          `Do not run a different command to do the same thing.`;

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

// Cards still open (or answered and not yet collected) by the exact call that raised them, each held for its turn's
// close until a call collects it (guard/held-asks.ts). A call the owner's guardrails queue raises no card: it waits on
// a need (guard/queue/queued-asks.ts), so the same call again answers at once as the first did.
const heldAsks = createHeldAsks<HostGateRefusal | undefined>();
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

// The call a card asks about, and the moment its verdict was logged at, which is the log entry the answer amends.
interface DeviceAsk {
    readonly conversationId: string;
    readonly machine: string;
    readonly command: string;
    readonly sentence: string;
    readonly at: number;
    // Asked because of the owner's hard rule, which asks every time whatever stands in the conversation.
    readonly hard: boolean;
    // How the call carries it: typed into the device rather than run on it (the card says so, since nothing runs until
    // something reads it), run as a command, or started as an application.
    readonly kind: ProgramKind;
    // Run as administrator: the card says so, and carries the agent's reason.
    readonly admin: AdminAsk | undefined;
    // Whether the judge had something to say about it (a class matched): its sentence then leads the card.
    readonly judged: boolean;
    // Where it runs, as the call named it: shown on the live card beside the command, since the yes covers both.
    readonly cwd?: string;
    readonly in?: string;
}

// How a card ended: `answer` is what the call answers (undefined forwards the command, a refusal is what the agent
// reads), `outcome` what a turn holding for the card wakes its conversation with.
type DeviceAnswer = HeldAnswer<HostGateRefusal | undefined>;

// Asks the owner on a card in the live turn and settles with their answer. `ended` settles the card at once: the turn's
// end (nobody answers a card in a turn that is over, and a yes given after it would run the command with nobody left to
// read what it did) or a stop while the turn's close held for it.
const askOwner = async (services: Services, guards: HostGuardDeps, run: LiveRun, ended: AbortSignal, ask: DeviceAsk): Promise<DeviceAnswer> => {
    const answerNotRecorded = (error: unknown): void =>
        services.logger.warn({ err: error, machine: ask.machine }, "safety log: the owner's answer on a device command was not recorded");
    const answered = await raiseRequest(
        guards.cards,
        { conversationId: ask.conversationId, push: (event) => run.push(event) },
        {
            kind: "permission",
            // Carries no words: an unanswered card is worded below, by whether the turn it was raised in is over.
            onAbort: { kind: "permission", requestId: "", decision: "deny" },
            // Card names the machine in its title: routine in a container, irreversible on somebody's actual laptop.
            raised: (requestId) => ({
                kind: "permission",
                requestId,
                toolName: `${ask.machine}__${toolOfKind(ask.kind)}`,
                title: ask.admin === undefined ? cardTitle(ask.kind, ask.machine) : `Run this as administrator on ${ask.machine}?`,
                displayName: ask.admin === undefined ? cardDisplayName(ask.kind, ask.machine) : `Run as administrator on ${ask.machine}`,
                // No marked spans: the title already says what matters here, that it runs on the machine, not the
                // container.
                program: {
                    text: excerptProgram(ask.command),
                    language: "bash",
                    truncated: false,
                    spans: [],
                    ...opt("cwd", ask.cwd === undefined ? undefined : clip(ask.cwd, QUEUED_WHERE_MAX)),
                    ...opt("in", ask.in === undefined ? undefined : clip(ask.in, QUEUED_IN_MAX)),
                },
                // `explain` and not `reason`: they would be the same sentence, printed twice on one card. An admin run
                // the judge had nothing to say about carries the agent's own reason instead, said as the agent's.
                ...(ask.admin === undefined || ask.judged ? { explain: ask.sentence } : { description: adminDescription(ask.admin) }),
            }),
            approves: (answer) => answer.decision !== "deny",
            alwaysAsks: ask.hard,
            // The owner's own hard rule on their own machine: their devices hear of it even while they work elsewhere.
            insist: ask.hard,
            signal: ended,
        },
    );
    if (answered.decision === "unanswered") {
        void services.safetyLog.answered(ask.at, "unanswered", "refused").catch(answerNotRecorded);
        return { answer: refusal(unanswered(ask.machine)), outcome: { decision: "unanswered" } };
    }
    if (answered.decision === "declined") {
        void services.safetyLog.answered(ask.at, "declined", "refused").catch(answerNotRecorded);
        const feedback = answered.reply.feedback?.trim();
        return {
            answer: refusal(
                feedback || `The user declined this, so it did not run on "${ask.machine}". Do not look for another way to achieve the same thing.`,
            ),
            outcome: { decision: "declined", ...(feedback ? { feedback } : {}) },
        };
    }
    void services.safetyLog.answered(ask.at, "allowed", "allowed").catch(answerNotRecorded);
    return { answer: undefined, outcome: { decision: "approved" } };
};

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
type DeviceRule = { readonly floor: true } | { readonly floor: false; readonly useCase: GuardrailUseCase; readonly decision: GuardrailDecision; readonly item: string };

const deviceRule = (
    services: Pick<Services, "guardrails" | "hosts">,
    machine: string,
    matches: ReturnType<typeof matchCommand>,
    admin: AdminAsk | undefined,
    conversationId: string | undefined,
): DeviceRule => {
    if (matches.some((match) => match.live && match.commandClass === "system.destructive")) {
        return { floor: true };
    }
    const useCase: GuardrailUseCase = admin === undefined ? "devices.commands" : "devices.admin";
    const item = services.hosts.cardFor(machine);
    const deletes = matches.some((match) => match.live && hardRuleClasses(DEVICE).has(match.commandClass));
    const tainted = conversationId !== undefined && conversationTaintSource(conversationId) !== undefined;
    return { floor: false, useCase, item, decision: services.guardrails.rule(useCase, { item, tainted, risky: deletes }) };
};

// What the safety log says beside the judge's sentence when the guardrails answered for the owner: which use case, and
// where its answer came from.
const unaskedWords = (machine: string, rule: Extract<DeviceRule, { floor: false }>): string =>
    ` Run without asking: ${rule.useCase} allows it on ${machine}, ${guardrailSourceWords(rule.decision, rule.item === machine ? `"${machine}"` : `"${machine}" (${rule.item})`)}.`;

// Why a call is queued rather than run, as the agent reads it.
const queuedBecause = (conversationId: string, decision: GuardrailDecision | undefined): string => {
    const source = conversationTaintSource(conversationId);
    return decision?.source !== "outside" && (decision !== undefined || source === undefined)
        ? `the owner's guardrails hold it for them ${decision === undefined ? "" : guardrailSourceWords(decision)}`.trimEnd()
        : `this turn took in outside content${source === undefined ? "" : ` (${taintWords(source)})`}`;
};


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

// The call as a queued need shows it, and as its words are built (guard/queue/queued-words.ts).
const deviceCall = (input: HostCommandInput): ShownCall => ({
    gate: "device-command",
    device: input.machine,
    program: input.command,
    how: input.kind,
    ...opt("admin", input.admin === undefined ? undefined : true),
    ...opt("cwd", input.cwd),
    ...opt("in", input.in),
});

// The exact call within its conversation, as the asked registry and the queued needs each hold it. A standing yes
// reaches a queued call where it would reach the card: only the auto-approve mark for one that asks every time.
const deviceCalls = (input: HostCommandInput, at: number, budgetMs: number) => {
    const key = askKey(input);
    return {
        asked: (id: string) => ({
            conversationId: id,
            key,
            waiting: () => refusal(stillWaiting(input.machine, input.kind === "typed", input.admin !== undefined)),
            budgetMs,
            arrivedAt: at,
        }),
        queued: (id: string, standing: QueuedStanding, ranStanding?: () => void): QueuedCall<HostGateRefusal | undefined> => ({
            conversationId: id,
            gate: "device-command",
            key,
            standing,
            refuse: refusal,
            go: (yes) => {
                if (yes.by === "standing") {
                    ranStanding?.();
                }
                return undefined;
            },
        }),
    };
};

// The same call again, while its card is open or its answer uncollected, or while its need stands (waiting, its yes
// unspent, or declined): no second judge, and no second card or need. Undefined where nothing stands for it.
const reattached = async (
    guards: HostGuardDeps,
    calls: ReturnType<typeof deviceCalls>,
    conversationId: string,
    asksAlways: boolean,
): Promise<{ readonly answer: HostGateRefusal | undefined } | undefined> => {
    const card = heldAsks.reattach(calls.asked(conversationId));
    return card === undefined ? createQueuedAsks(guards.queue).reattach(calls.queued(conversationId, asksAlways ? "mark" : "any")) : { answer: await card };
};

// The need a queued call raises: the card's title, the call, why it was queued, and the safety log's row it settles.
const deviceNeed = (ask: WouldAsk, rule: Extract<DeviceRule, { floor: false }>, conversationId: string): QueuedRaise => ({
    title: ask.input.admin === undefined ? cardTitle(ask.input.kind, ask.input.machine) : `Run this as administrator on ${ask.input.machine}?`,
    ...opt("why", ask.input.admin?.why),
    subject: {
        call: deviceCall(ask.input),
        useCase: rule.useCase,
        item: rule.item,
        source: rule.decision.source,
        because: queuedBecause(conversationId, rule.decision),
        explain: ask.verdict.sentence,
        loggedAt: ask.at,
    },
});

// A command the judge and the hard rule would ask about, with what the gate knows of it by then.
interface WouldAsk {
    readonly input: HostCommandInput;
    readonly at: number;
    readonly matches: ReturnType<typeof matchCommand>;
    readonly verdict: SafetyVerdict;
    readonly asksAlways: boolean;
    readonly record: ReturnType<typeof recorder>;
    readonly logged: Parameters<typeof recorder>[2];
    readonly calls: ReturnType<typeof deviceCalls>;
}

// What happens to a command that would ask: the owner's guardrails for this computer answer first, live turn or not
// (allowed, nobody is asked and the log says why); then a queued call answers at once with its card up, and an asked one
// waits on its card as long as its budget lets it.
const answerAsk = async (services: Services, guards: HostGuardDeps, ask: WouldAsk): Promise<HostGateRefusal | undefined> => {
    const { input, verdict, record } = ask;
    const { conversationId, machine, kind, admin } = input;
    const rule = deviceRule(services, machine, ask.matches, admin, conversationId);
    const answer = rule.floor ? "ask" : rule.decision.rule;
    if (!rule.floor && answer === "allow") {
        recorder(services, ask.at, { ...ask.logged, sentence: `${verdict.sentence}${unaskedWords(machine, rule)}` })("allowed");
        return undefined;
    }
    if (answer === "never") {
        record("refused");
        return refusal(`Refused: ${verdict.sentence} Your owner's guardrails do not allow this on "${machine}". Do not look for another way to do it.`);
    }
    const run = conversationId === undefined ? undefined : guards.turnRun(conversationId);
    if (conversationId === undefined || run === undefined || run.done) {
        // The unaskable case: a detached call or an ended turn, with no stream left to draw a card in.
        record("refused");
        return refusal(
            `Held for the owner: ${verdict.sentence} This call arrived outside a live turn, so there was nowhere to ask them and it was not run on "${machine}".`,
        );
    }
    const asked: DeviceAsk = {
        conversationId,
        machine,
        command: input.command,
        sentence: verdict.sentence,
        at: ask.at,
        kind,
        admin,
        hard: ask.asksAlways,
        judged: ask.matches.length > 0,
        ...opt("cwd", input.cwd),
        ...opt("in", input.in),
    };
    // Queued: no card; a need waits for the owner, and the call answers at once so the turn carries on and may end. A
    // standing yes in the conversation runs it, as it would have answered the card.
    if (!rule.floor && answer === "queue") {
        const ranStanding = () => recorder(services, ask.at, { ...ask.logged, sentence: `${verdict.sentence} Run without asking: a standing yes in this conversation allowed it.` })("allowed");
        const call = ask.calls.queued(conversationId, ask.asksAlways ? "mark" : "any", ranStanding);
        return createQueuedAsks(guards.queue).queue(call, () => deviceNeed(ask, rule, conversationId), () => record("queued"));
    }
    // Asked whoever started the turn: a card nobody has answered yet waits for the owner, it is not a refusal.
    record("asked");
    return heldAsks.ask(ask.calls.asked(conversationId), {
        raise: (ended: AbortSignal) => askOwner(services, guards, run, ended, asked),
        told: wakeWords(callWords(deviceCall(input))),
        held: guards.held,
        finished: run.waitUntilFinished(),
    });
};

// Judges one command headed for `machine`; undefined forwards it, a refusal answers the agent and never touches the
// tunnel. No live turn means no judgment (forwarded): there's no card, taint bit or policy snapshot to use, and the
// machine's own scopes still hold.
export const judgeHostCommand = async (
    services: Services,
    guards: HostGuardDeps,
    input: HostCommandInput,
    budgetMs: number = CALL_BUDGET_MS,
): Promise<HostGateRefusal | undefined> => {
    const at = Date.now();
    const { kind, admin, conversationId } = input;
    const barred = await barredAsAdmin(services, input.machine, admin);
    if (barred !== undefined) {
        return refusal(barred);
    }
    // At `device` locus, paths mean the owner's machine, not an image: /usr, /etc, a Docker volume are real here.
    const matches = matchCommand(input.command, { locus: DEVICE });
    const classes = matches.map((match) => match.commandClass);
    // Tier 1: nothing matched, so nothing to judge and no model spent; most commands land here. An admin run is asked
    // about all the same.
    if (matches.length === 0 && admin === undefined) {
        return undefined;
    }
    const calls = deviceCalls(input, at, budgetMs);
    const asksAlways = asksEveryTime(matches, admin);
    const open = conversationId === undefined ? undefined : await reattached(guards, calls, conversationId, asksAlways);
    if (open !== undefined) {
        return open.answer;
    }
    // What the device itself refuses without its destructive switch, the same live reading its own shell makes: asked
    // first, since a card here could only end in "Allow once" followed by the device refusing anyway.
    const gated = matches.filter((match) => match.live && hardRuleClasses(DEVICE).has(match.commandClass)).map((match) => match.commandClass);
    if (gated.length > 0 && (await deviceScopesOf(services, input.machine))?.destructive === "off") {
        return refusal(switchedOff(input.machine, gated, kind === "typed"));
    }
    const { verdict, judging } = await commandVerdict(services, guards, input, classes);
    // Only "on" lets the verdict decide; "off"/"watch" just log it, and the hard rule can only tighten the result.
    const enforced = judging === "on" ? verdict.decision : "allow";
    const decision = asksAlways && enforced === "allow" ? "ask" : enforced;
    // Logs the judge's own decision, not the enforced one: an "ask" beside "allowed" means watch mode would refuse.
    const logged = { program: excerptProgram(input.command), classes, decision: verdict.decision, sentence: verdict.sentence, machine: input.machine };
    const record = recorder(services, at, logged);
    if (decision === "allow") {
        // Nothing was judged at "off", so no row is written: it would only repeat the setting back to the log.
        if (judging !== "off") {
            record("allowed");
        }
        return undefined;
    }
    if (decision === "refuse") {
        record("refused");
        return refusal(`Refused: ${verdict.sentence} Your owner's safety policy does not allow this on "${input.machine}".`);
    }
    return await answerAsk(services, guards, { input, at, matches, verdict, asksAlways, record, logged, calls });
};
