import { commandJudgments } from "../safety/command-judge-cache.js";
import type { HookCallbackMatcher, HookEvent } from "@anthropic-ai/claude-agent-sdk";
import type { CommandClass,CommandLocus } from "@intentic/sandbox-contract/schemas/command-admission";
import type { DeclaredCommand, OutboundCall } from "../activity/outbound.js";
import { outboundCallOf } from "./outbound-guard.js";
import { mainLineOutcome } from "../git/main-line-guard.js";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { COMMAND_CLASS_LABELS, type CommandContext, type CommandMatch, matchCommand } from "@intentic/sandbox-contract/policy/command-classes";
import type { CommandJudgeMode, SafetyLogEntry, SafetyVerdict } from "@intentic/sandbox-contract/policy/safety-policy";
import type { ProgramAsk } from "@intentic/sandbox-contract/events/requests";
import type { CommandJudge, JudgeFacts } from "../agent/tools/command-judge.js";
import { RoleModelUnsetError } from "../seams/role-model-unset.js";
import { JS_TOOL_NAME } from "../seams/js-tool-names.js";
import { opt } from "../opt.js";
import { commandRun } from "./actions.js";
import { classifiedWithSecrets } from "./credential-files.js";
import { guard } from "./guard.js";
import { sharedSandboxOutcome } from "../safety/shared-sandbox-refusals.js";
import { excerptProgram } from "../safety/safety-log.js";
import type { TurnTaint } from "./turn-taint.js";
import type { ParkedCards } from "../conversations/actor/parked-cards.js";
import type { ClassifiedInstall } from "../environment/runtime-installs.js";
import type { ProjectInstallGate } from "../agent/providers/project-installs.js";
import { type AskDeps, askInStream, askPerson, type Judged, type PersonAsk, type Question } from "./ask-person.js";
import type { NeedAnswer } from "@intentic/sandbox-contract/schemas/needs";
import { QUEUED_WHERE_MAX } from "@intentic/sandbox-contract/schemas/queued-need";
import type { Asked } from "./ask-words.js";
import { cardRun } from "./card-offers.js";
import { commandWords, programAsk } from "./command-cards.js";
import { checkoutAt, commandFolder } from "./command-folder.js";
import { clip } from "./queue/queued-asks.js";

// Second layer under the admission floor (guard/actions.ts sessionStart): what an already-running session's commands
// may do. Four tiers run in `consult`: triage, an un-waivable hard rule, a judge, then a person; only the last
// interrupts anyone. A card waits for its answer whoever started the turn: an unattended turn's is answered when the
// owner gets to it, never turned into a refusal.

export interface CommandGuardOptions {
    // The owner's policy text, snapshotted once per turn; edits take effect on the next turn, not mid-turn.
    readonly policy: string;
    // Mode (off/watch/on), snapshotted per turn like the policy from the owner's guardrail for `sandbox.commands`
    // (agent/run/turn/turn-safety.ts: allow is off, ask is on); the hard rule applies at every setting.
    readonly judging: CommandJudgeMode;
    // Nobody at a composer when the turn started (automation, loop, chore). Told to the judge, which may weigh that an
    // ask waits for the owner; never a refusal.
    readonly unattended: boolean;
    // Whether a person has since steered this turn, read per command rather than snapshotted like the two above: an
    // unattended turn somebody is visibly typing into has somebody watching after all. Absent reads as nobody.
    readonly steered?: (() => boolean) | undefined;
    // Whether this transport can pause for an answer; false if the runtime's own watchdog aborts a paused turn.
    readonly canPark?: boolean;
    // The owner's guardrail on a declared outward command (guard/outbound-guard.ts OutwardGate), asked on every command
    // before the safety tiers, on every runtime this guard serves: undefined lets it run, a string is the refusal (never,
    // a queue answered at once, a declined card, the approvals queue where no card can go up). Absent asks nothing.
    readonly outward?: OutwardCheck | undefined;
    // The outward commands the enabled extensions declare (capabilities/broker/outward-actions.ts), what the guardrail is
    // read against; absent recognises none.
    readonly outwardCommands?: readonly DeclaredCommand[] | undefined;
    // The turn's own signal, so a parked card settles when the turn is stopped instead of holding it open.
    readonly signal: AbortSignal;
    // Where a card drawn in the turn's own stream is parked, so the owner's answer finds it.
    readonly cards: Pick<ParkedCards, "create">;
    // The conversation this gate's questions are asked in, as needs that outlive their call (guard/ask-person.ts), and how
    // long one call holds for its answer, from its arrival, before answering that it still waits. Without `held`, or with no
    // live turn in it (a turn this sandbox runs for another), the card is drawn in the turn's own stream and the call waits
    // until it settles.
    readonly held?: (AskDeps & { readonly conversationId: string }) | undefined;
    readonly budgetMs?: number | undefined;
    // The turn's folder: where a command runs whose call names no other, and a script always (guard/command-folder.ts).
    readonly cwd?: string;
    // Whether that cwd is the conversation's OWN copy, which only an isolated turn has. Absent reads as a tree shared
    // with the owner, so a caller that doesn't know gets the guard rather than a hole.
    readonly ownCheckout?: boolean;
    // The sandbox runs hands-off (TurnPolicy.handsOff): with `ownCheckout`, a `git push` of a repository the sandbox keeps
    // is refused outright, since it backs up by itself once the work is accepted (safety/shared-sandbox-refusals.ts).
    // Absent is hands-on.
    readonly handsOff?: boolean;
    // This turn's outside-content bit (guard/turn-taint.ts), read per command rather than snapshotted.
    readonly taint: TurnTaint;
    // Asks the judge; a rejection means no rung answered. Callback-shaped, so this module knows nothing about accounts
    // or quotas.
    readonly judge?: CommandJudge | undefined;
    // Logs every judged command, allowed ones too, fire-and-forget so a failure here can't block the command.
    readonly log?: ((entry: SafetyLogEntry) => void) | undefined;
    // Writes what a person's answer to a card drawn in the turn's own stream leaves behind, as a need's own does
    // (conversations/asks/ask-calls.ts `permissionAnswered`): the logged `ask` amended, a line the owner accepted (the Always
    // button) kept. `answer` is undefined where nobody's came. Awaited before the command goes on. Absent offers no Always
    // button.
    readonly answered?: ((question: Question, answer: NeedAnswer | undefined, by: string | undefined) => Promise<void>) | undefined;
    // Which owner computer this judges for, absent for the sandbox itself; selects the matching policy half.
    readonly machine?: string | undefined;
    // The turn's project-install rule (agent/providers/project-installs.ts): a shell command that installs a project's
    // dependencies is decided here, ahead of the safety tiers, so Claude Code's hook, Codex's approval request and
    // Cursor's shell hook all meet the same answer. Absent for a gate with no turn behind it (a device, a watch).
    readonly installs?: ProjectInstallGate | undefined;
    // Every image-scoped install (apt, a global npm, pip outside a venv), recorded for the runtime-install ledger as it
    // is asked about; the drift sweep drafts the durable step from there.
    readonly onImageInstall?: ((installs: readonly ClassifiedInstall[], command: string) => void) | undefined;
}

// One declared outward command as the guardrail is asked about it: the action, the command's text, whether this runtime
// can wait on a card, and the turn's signal.
export type OutwardCheck = (ask: {
    readonly call: OutboundCall;
    readonly program: string;
    readonly canWait: boolean;
    readonly signal: AbortSignal;
}) => Promise<string | undefined>;

// What's about to run, in the words the card will use. Carried by the caller, since only it knows whether this is a
// shell line, a script, or a vendor tool call.
export interface GuardSubject {
    // Cards file under this tool name, matching both the client's rendering and the SDK hook.
    readonly toolName: string;
    // The card's chip: "Run command", "Run code".
    readonly displayName: string;
    // Word for the thing being held; used only when the hard rule writes the card's title.
    readonly noun: string;
    // Which grammar colours the card and names it in the explainer's prompt (Shiki's names).
    readonly language: ProgramAsk["language"];
}

const BASH_SUBJECT: GuardSubject = { toolName: "Bash", displayName: "Run command", noun: "command", language: "bash" };
// Exported for the runtimes that mount the backend as their own tool rather than through a hook, and so consult from
// inside the handler; the card must name the same subject wherever the script came from.
export const JS_SUBJECT: GuardSubject = { toolName: JS_TOOL_NAME, displayName: "Run code", noun: "script", language: "javascript" };

// A vendor runtime's own command tool, whatever it's called; one subject serves all of them.
export const vendorSubject = (toolName: string): GuardSubject => ({ toolName, displayName: "Run command", noun: "command", language: "bash" });

// Allow, run it, with `context` for the model where the runtime can carry it (Claude Code's additionalContext,
// Cursor's agent message). Refuse, do not, and hand `reason` back to the model as the refusal.
export type GuardOutcome = { readonly allow: true; readonly context?: string } | { readonly allow: false; readonly reason: string };

// Where one command runs, when the runtime says so per command rather than once per turn. A relative folder is read
// against the turn's.
export interface CommandWhere {
    readonly cwd?: string | undefined;
}

const ALLOWED: GuardOutcome = { allow: true };

export interface CommandGuard {
    // Whether anything can refuse this turn; runtimes read it before deciding to enable their approval channel.
    readonly enforcing: boolean;
    // A generator, not a Promise+push callback: a vendor runtime already inside its own for-await loop can `yield*` the
    // card in place. A promise+push shape would deadlock exactly that caller.
    readonly consult: (program: string, subject: GuardSubject, where?: CommandWhere) => AsyncGenerator<AgentEvent, GuardOutcome>;
}

// Drives a consult from a caller that emits by callback rather than by yielding: every frame goes to `push` in order,
// and the verdict comes back.
export const consultWith = async (
    gate: CommandGuard,
    program: string,
    subject: GuardSubject,
    push: (event: AgentEvent) => void,
    where?: CommandWhere,
): Promise<GuardOutcome> => {
    const consulting = gate.consult(program, subject, where);
    let step = await consulting.next();
    while (step.done !== true) {
        push(step.value);
        step = await consulting.next();
    }
    return step.value;
};

// Every command here runs in this container; a device command is judged in hosts/host-command-guard.ts instead.
const SANDBOX: CommandLocus = "sandbox";

// Takes matches, not classes, so `live` rides along: a class whose every fragment sits in a comment, or a heredoc or
// quoted arg no shell reads, is one the hard rule declines. One consult per class, not a decide handed a list.
const hardRuled = (matches: readonly CommandMatch[]): CommandClass | undefined =>
    matches.find((match) => guard(commandRun, { commandClass: match.commandClass, locus: SANDBOX, live: match.live }).effect !== "allow")
        ?.commandClass;

// Whether anybody is watching right now, for the judge. `unattended` says how the turn STARTED; a steer says who is
// here now, and the second outranks the first.
const nobodyWatching = (options: CommandGuardOptions): boolean => options.unattended && options.steered?.() !== true;

// `off` is the owner's choice: the hard rule alone decides, and nothing else asks.
const JUDGE_OFF = `The safety judge is turned off, so this was decided by the standing rule alone.`;

// The judge is on and gave no verdict, so the command is asked about rather than run unjudged, whether or not the hard
// rule matched too. (2026-12-02) No model set: the judge's models are read from settings.json, which an agent can write, so emptying
// them once turned the owner's `sandbox.commands: ask` into allow. (2026-12-04) None of them answered: until then that
// allowed, the same loophole through an outage an agent can provoke too (a bad base URL, a key it exhausts, a network it
// controls), so the guard the owner switched on silently went off.
const UNSET_VERDICT: SafetyVerdict = { decision: "ask", sentence: `No model is set for the safety judge, so this is asked about rather than run unjudged.` };
const UNREACHABLE_VERDICT: SafetyVerdict = { decision: "ask", sentence: `The safety judge could not be reached, so this is asked about rather than run unjudged.` };

const unjudgedVerdict = (error: unknown): SafetyVerdict => (error instanceof RoleModelUnsetError ? UNSET_VERDICT : UNREACHABLE_VERDICT);

// What the owner can change so a refused command could run, said last in a refusal on an agent that cannot ask. A verdict
// the judge did not give (one of the two above, by identity, so no sentence a model writes passes for one) is changed by
// its models, not by any line of the policy.
const remedyFor = (verdict: SafetyVerdict): string =>
    verdict === UNSET_VERDICT || verdict === UNREACHABLE_VERDICT
        ? `The owner can check the safety judge's models in Sandbox ▸ Agent ▸ Jobs, or run this on an agent that can ask.`
        : `The owner can change their safety policy, or run this on an agent that can ask.`;

// Why a command can't be asked about (or undefined if a card can be raised): a property of the runtime, not of the
// policy or of who is watching.
const cannotAsk = (verdict: SafetyVerdict, options: CommandGuardOptions): string | undefined =>
    options.canPark === false ? `${verdict.sentence} This agent cannot pause to ask, so it was refused instead. ${remedyFor(verdict)}` : undefined;

// A judge that failed this quickly most likely met a blip (a dropped connection, a provider's momentary error), so it is
// asked once more before the command is held; one that took longer already spent that time, and is not asked again.
const QUICK_FAILURE_MS = 5_000;

// The judge's verdict, or the ask that stands in for one it did not give, here and for a device command
// (hosts/host-command-guard.ts). Asked a second time only after a quick failure: never when no model is set, which a
// second ask cannot change, nor once `signal` has ended the wait.
export const judgedOrAsked = async (
    judge: () => Promise<SafetyVerdict>,
    signal: AbortSignal,
    quickMs: number = QUICK_FAILURE_MS,
): Promise<SafetyVerdict> => {
    const from = Date.now();
    try {
        return await judge();
    } catch (error) {
        if (error instanceof RoleModelUnsetError || signal.aborted || Date.now() - from >= quickMs) {
            return unjudgedVerdict(error);
        }
    }
    return await judge().catch(unjudgedVerdict);
};

// The turn's signal, ended too once a call's budget is spent: an outward card the call stops waiting on stays up for the
// same call again (guard/outbound-guard.ts).
const budgetSignal = (options: CommandGuardOptions): AbortSignal =>
    options.budgetMs === undefined ? options.signal : AbortSignal.any([options.signal, AbortSignal.timeout(options.budgetMs)]);

// The owner's guardrail on one command, asked first in every consult: a refusal for a declared outward send it does not
// let run now, else undefined.
const outboundOutcome = async (options: CommandGuardOptions, program: string): Promise<GuardOutcome | undefined> => {
    const call = options.outward === undefined ? undefined : outboundCallOf(program, options.outwardCommands ?? []);
    if (call === undefined || options.outward === undefined) {
        return undefined;
    }
    const reason = await options.outward({ call, program, canWait: options.canPark !== false, signal: budgetSignal(options) });
    return reason === undefined ? undefined : { allow: false, reason };
};

/** Asks a person one of this gate's own questions, a command's or an install's, wherever this turn can. */
export type PersonAsker = (question: Omit<PersonAsk, "conversationId" | "wait">) => AsyncGenerator<AgentEvent, Asked>;

// Asked in the conversation's live turn where there is one, so the call answers within its budget, counted from its arrival,
// and its question outlives it; else drawn in the turn's own stream.
const askerFor = (options: CommandGuardOptions, arrivedAt: number): PersonAsker => {
    const { held } = options;
    const live = held === undefined || cardRun(held, held.conversationId) === undefined ? undefined : held;
    return async function* asker(question) {
        const ask: PersonAsk = {
            ...question,
            conversationId: live?.conversationId,
            wait: { budgetMs: options.budgetMs, arrivedAt, signal: options.signal },
        };
        return live === undefined ? yield* askInStream(options.cards, ask, async (...said) => options.answered?.(...said)) : await askPerson(live, ask);
    };
};

// One command and the folder it runs in: what a yes to it is a yes to.
interface Held {
    readonly program: string;
    readonly subject: GuardSubject;
    readonly folder: string | undefined;
}

// 2026-12-29: a yes was kept by the text alone, so `npm publish` allowed in one package published another with no card.
const heldKey = ({ program, subject, folder }: Held): string => JSON.stringify([subject.toolName, program, folder ?? null]);

// What the judge is told beside the program.
const judgeFacts = (options: CommandGuardOptions, { subject, folder }: Held, classes: readonly CommandClass[]): JudgeFacts => ({
    consequences: classes.map((commandClass) => COMMAND_CLASS_LABELS[commandClass]),
    // Nobody watching right now, a steer included, so the judge knows an ask waits for the owner.
    unattended: nobodyWatching(options),
    language: subject.language,
    ...opt("cwd", folder),
    ...opt("outsideSource", options.taint.source()),
    ...opt("machine", options.machine),
});

// The question as its card. Its title is the judge's own sentence; the hard rule instead titles what the command would
// wipe or delete, by name.
const commandCard = (
    { program, subject, folder }: Held,
    matches: readonly CommandMatch[],
    { hard, sentence, line }: { readonly hard: CommandClass | undefined; readonly sentence: string; readonly line: string | undefined },
): Question["card"] => ({
    kind: "permission",
    toolName: subject.toolName,
    title: hard === undefined ? sentence : `This ${subject.noun} would ${matches.find((match) => match.commandClass === hard)?.consequence ?? COMMAND_CLASS_LABELS[hard]}`,
    displayName: subject.displayName,
    program: { ...programAsk(program, subject, matches, hard), ...opt("cwd", folder === undefined ? undefined : clip(folder, QUEUED_WHERE_MAX)) },
    ...opt("explain", hard === undefined ? undefined : sentence),
    // Label is the exact line to add, so nobody accepts a rule unread; shown only when there is one to remember, and never
    // under the hard rule, which no line can waive: pressing it would only write a line that changes nothing, and the next
    // such command would ask again.
    ...opt("alwaysLabel", line === undefined ? undefined : `Always: ${line}`),
});

export const createCommandGuard = (options: CommandGuardOptions): CommandGuard => {
    // What the user has already said yes to this turn, by `heldKey`, so a yes means only this command in this folder.
    const granted = new Set<string>();
    // Whether a push of the sandbox's own repositories is refused, read once: the mode and the placement are the turn's,
    // fixed as it was planned.
    const pushScope = { push: options.handsOff === true && options.ownCheckout === true };
    const context: CommandContext = {
        locus: SANDBOX,
        ...(options.ownCheckout === true ? { ownCheckout: true, ...opt("checkout", checkoutAt(options.cwd)) } : {}),
    };

    const record = (entry: Omit<SafetyLogEntry, "at">, at: number): void => {
        options.log?.({ at, ...entry });
    };

    // Reuse a verdict only for the same program and facts, including fresh secret metadata and turn taint.
    const askJudge = commandJudgments(options.judge, options.signal);

    // The first allowed install of the turn says where it writes and what outlasts it; later ones need not repeat it.
    let placementTold = false;

    // Tier 0, a shell command's installs: an image install is recorded, a project install decided by where it writes
    // and the owner's setting. Undefined lets the command on to the safety tiers with nothing to say; a refusal stops it.
    async function* installTier({ program, subject, folder }: Held, ask: PersonAsker): AsyncGenerator<AgentEvent, GuardOutcome | undefined> {
        const installs = options.installs;
        if (subject.language !== "bash" || installs === undefined) {
            return undefined;
        }
        const { rule } = installs;
        const command = rule.agentCommand(program);
        const images = rule.classifyImageInstalls(command);
        if (images.length > 0) {
            options.onImageInstall?.(images, command);
        }
        const projects = rule.projectInstallsOf(program, folder ?? installs.root);
        if (projects.length === 0) {
            return undefined;
        }
        const verdict = yield* rule.consult(command, projects, installs, options.canPark === false ? undefined : ask);
        if (!verdict.allow) {
            return verdict;
        }
        const told = [...(placementTold ? [] : [verdict.note]), ...verdict.unprepared];
        placementTold = true;
        return told.length === 0 ? ALLOWED : { allow: true, context: told.join(" ") };
    }

    // Tiers 2 and 3, run where nothing stands for the command already: the judge, then what the owner is asked.
    const judged = async (held: Held, matches: readonly CommandMatch[], hard: CommandClass | undefined): Promise<Judged> => {
        const { program } = held;
        const classes = matches.map((match) => match.commandClass);
        const at = Date.now();
        // Tier 2: a judge that gives no verdict, unset or unreachable, asks (enforced only at `on`), and `off` never asks
        // at all.
        const verdict: SafetyVerdict =
            options.judging === "off"
                ? { decision: "allow", sentence: JUDGE_OFF }
                : await judgedOrAsked(() => askJudge(program, judgeFacts(options, held, classes)), options.signal);
        // What's enforced, not what was said: only `on` obeys the verdict; `off` and `watch` never do.
        const enforced = options.judging === "on" ? verdict.decision : "allow";
        // The hard rule can only make a verdict stricter, never looser: allow becomes ask, refuse stays refuse.
        const decision = hard !== undefined && enforced === "allow" ? "ask" : enforced;
        // Row keeps the judge's own word, not the enforced one, so ask-but-allowed stays distinct from
        // allow-but-asked.
        const entry = { program: excerptProgram(program), classes, decision: verdict.decision, sentence: verdict.sentence };
        if (decision === "allow") {
            // At `off` there's no verdict to log; a row saying "allowed, nobody looked" would just repeat the
            // setting.
            if (options.judging !== "off") {
                record({ ...entry, outcome: "allowed" }, at);
            }
            return { run: true };
        }
        if (decision === "refuse") {
            record({ ...entry, outcome: "refused" }, at);
            return { refuse: `${verdict.sentence} Refused by your owner's safety policy.` };
        }
        // Checked after the judge, not before, so the log still records what would have happened.
        if (granted.has(heldKey(held))) {
            record({ ...entry, outcome: "allowed", answer: "allowed" }, at);
            return { run: true };
        }
        const unaskable = cannotAsk(verdict, options);
        if (unaskable !== undefined) {
            record({ ...entry, outcome: "refused" }, at);
            return { refuse: unaskable };
        }
        const line = hard === undefined && options.answered !== undefined ? verdict.policyLine : undefined;
        return {
            card: commandCard(held, matches, { hard, sentence: verdict.sentence, line }),
            ...opt("keeps", line === undefined ? undefined : { keeps: "policy-line" as const, line }),
            // The row its answer amends.
            loggedAt: at,
            decided: (how) => record({ ...entry, outcome: how === "standing" ? "allowed" : "asked" }, at),
        };
    };

    async function* safetyTiers(held: Held, ask: PersonAsker): AsyncGenerator<AgentEvent, GuardOutcome> {
        // Matched, not merely classified, so the fired fragments are in hand if this ends on a card. The files it names
        // are read for secrets.access at every command, since a watched file's contents can change mid-turn.
        const matches = await classifiedWithSecrets(held.folder, (holdsSecret) => matchCommand(held.program, { ...context, holdsSecret }));
        // Tier 1: nothing matched, nothing to judge; the overwhelming majority of commands stop here for free.
        if (matches.length === 0) {
            return ALLOWED;
        }
        // Tier 1.5, the hard rule: un-waivable, applied first, and the only verdict allowed to title the card. It asks every
        // time: a standing "allow everything" never answers it, as no policy line waives it.
        const hard = hardRuled(matches);
        const asked = yield* ask({
            gate: "command",
            key: heldKey(held),
            words: commandWords(held.program, held.subject, held.folder),
            standing: hard === undefined ? "any" : "mark",
            judge: () => judged(held, matches, hard),
        });
        if (!asked.yes) {
            return { allow: false, reason: asked.text };
        }
        if (asked.by === "card") {
            granted.add(heldKey(held));
        }
        return ALLOWED;
    }

    return {
        enforcing: true,
        async *consult(program, subject, where) {
            const ask = askerFor(options, Date.now());
            const folder = commandFolder(program, subject, where, options.cwd);
            const held: Held = { program, subject, folder };
            // A walk of a shared root, a change to the shared stash or a kill of everything running is refused before any
            // policy or person is asked, since it costs the other conversations here (safety/shared-sandbox-refusals.ts).
            // So is a push from a hands-off sandbox's own checkout, which would send work nobody accepted yet.
            const shared = subject.language === "bash" ? sharedSandboxOutcome(program, folder, pushScope) : undefined;
            if (shared !== undefined) {
                return shared;
            }
            const installed = (await outboundOutcome(options, program)) ?? mainLineOutcome(context, program) ?? (yield* installTier(held, ask));
            if (installed?.allow === false) {
                return installed;
            }
            const safety = yield* safetyTiers(held, ask);
            // The install's note rides an allowed command; a command the safety tiers refused is refused whatever it
            // installs.
            return safety.allow && installed?.allow === true && installed.context !== undefined ? installed : safety;
        },
    };
};

// Bash and the JS backend are one question to the rulebook: the classifier's patterns are uncheckpointed substrings, so
// both get judged alike. One gate over both, or a command rule wouldn't reach the other.
const EXECUTION_SOURCES = [
    { field: "command", subject: BASH_SUBJECT },
    { field: "code", subject: JS_SUBJECT },
] as const;

const refuse = (reason: string): { hookSpecificOutput: Record<string, unknown> } => ({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
});

// Claude Code's limit on a PreToolUse hook, set on the matcher rather than left to the CLI's default: past it the CLI
// drops the call with "PreToolUse hook did not respond before its timeout", which says nothing of a card.
const HOOK_TIMEOUT_S = 600;
// How long a call waits on any card of this gate before it answers that the card is still up: a minute under that limit, so
// the agent reads the gate's words rather than the CLI's. 2026-12-08: the hook waited with no budget, so the CLI cut it at
// 600 s and every retry raised another card; 2026-12-21: an install's card, asked ahead of the safety tiers, still did.
export const HOOK_CARD_BUDGET_MS = (HOOK_TIMEOUT_S - 60) * 1000;

// Claude Code transport over the gate: a hook is a callback, so frames go out via the `push` passed in. Takes options
// plus push rather than a built gate, so "always" grants are shared across both matchers.
export const commandGateHooks = (
    options: CommandGuardOptions & { readonly push: (event: AgentEvent) => void },
): Partial<Record<HookEvent, HookCallbackMatcher[]>> => {
    const gate = createCommandGuard({ ...options, budgetMs: options.budgetMs ?? HOOK_CARD_BUDGET_MS });
    const gateFor =
        (source: (typeof EXECUTION_SOURCES)[number]) =>
        async (input: { hook_event_name: string; tool_input?: unknown; cwd?: string }): Promise<Record<string, unknown>> => {
            if (input.hook_event_name !== "PreToolUse") {
                return {};
            }
            const program = (input.tool_input as Record<string, unknown>)[source.field];
            if (typeof program !== "string") {
                return {};
            }
            // The shell's own cwd, which a `cd` in an earlier call moved; the turn's is the fallback.
            const outcome = await consultWith(gate, program, source.subject, options.push, { cwd: input.cwd === "" ? undefined : input.cwd });
            if (!outcome.allow) {
                return refuse(outcome.reason);
            }
            return outcome.context === undefined ? {} : { hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: outcome.context } };
        };
    return {
        PreToolUse: EXECUTION_SOURCES.map((source) => ({ matcher: source.subject.toolName, hooks: [gateFor(source)], timeout: HOOK_TIMEOUT_S })),
    };
};
