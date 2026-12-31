import { MUSE } from "@intentic/sandbox-contract/models/agent-runtimes";
import { whenAborted, within, withDeadline } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type SteeringChannel, steeringRelay } from "../../agent/checkpoints/agent-steering.js";
import { personOfTurn } from "../../agent/person/person.js";
import { loadAttachments } from "../../agent/prompt/attachment-images.js";
import { withFileNote } from "../../sessions/vocabulary/attachment-note.js";
import type { AgentRequest, MuseCredential } from "../../agent/providers/agent-request.js";
import { POST_PLAN_MODE } from "../../agent/run/harness/claude-code-runner.js";
import { vendorShellEnv } from "../../agent/run/vendor-shell-env.js";
import { type HeldRun, heldProcessOf } from "../../agent/run/held/held-run.js";
import { endOf } from "../../agent/run/held/said-lines.js";
import { opt } from "../../opt.js";
import { workloadStamp } from "../../seams/workload-stamp.js";
import { musePlanGroups } from "../../usage/muse/muse-usage.js";
import { PLAN_PREAMBLE, type PlanPhaseResult, planMode } from "../decorators/plan-mode.js";
import {
    DEFAULT_TURN_TIMEOUTS,
    EXPIRED,
    idleWait,
    SETTLED,
    type TurnTimeouts,
    type TurnWatchdog,
    turnTimeoutsFor,
    turnWatchdog,
    watchedPull,
    expiredFrame,
} from "../decorators/turn-watchdog.js";
import { vendorTurnGate } from "../decorators/vendor-gate.js";
import { answerApproval, answerApprovalStage, answerQuestions, type MuseAsks, musePosture } from "./muse-asks.js";
import { MUSE_CLI_MISSING, museCli } from "./muse-cli.js";
import { pastOf } from "./muse-held.js";
import { type MuseHost, type MuseHostOpener, mspErrorKind, openMuseHost } from "./muse-host.js";
import { museEndpointConfigHome } from "./muse-settings.js";
import { museFailureFrame, museFrames, museStreamState, type MuseStreamState, museUsageFrame } from "./muse-stream.js";
import {
    AcceptedSchema,
    ModelListSchema,
    type MuseEvent,
    type MuseJson,
    readMuseEvent,
    SessionOpenedSchema,
    TurnStartedAnswerSchema,
    UsageAnswerSchema,
} from "./muse-wire.js";

// Muse Code for the Services seam: AgentRequest in, AgentEvent frames out, over one `muse serve` host per turn speaking
// the Muse Session Protocol. The session lives in Muse's own store (durable host), so a later turn resumes it on a fresh
// host; the turn's MCP servers ride the session's own config, approvals and questions come back as cards, steering lands
// as turn/steer, and Muse's typed failures are coded for auto-resume.

type MuseRequest = AgentRequest<MuseCredential>;

// `--disable-sandbox`: the container (and an isolated turn's namespace) is the boundary, as Codex runs with full access;
// Muse's own sandbox would also cut the network to a proxy the daemon does not run. `--trust-workspace`: the workspace's
// AGENTS.md and rules load without a trust prompt nobody could answer, and nothing is saved by it.
const HOST_ARGS = ["--disable-sandbox", "--trust-workspace"] as const;

// A sealed request's host (agent-request.ts `policy.sealed`): Muse's `empty` preset offers the model no tool at all, an
// untrusted workspace loads no rules, and its session is kept in memory. The switches beside the preset say the same of
// the shell, writes and questions, for a preset a later Muse fills (checked on 1.5.1, 2026-12-22). Such a host fixes what
// a session may do and refuses one that names a profile, so none is named. An empty reminder roster keeps Muse's reminder
// observer from spending a second model call on the plan after each answer.
const SEALED_ARGS = ["--disable-sandbox", "--preset", "empty", "--no-session-log", "--disable-shell", "--disable-write", "--disable-request-user-input", "-c", "run.reminder_roster=[]"] as const;

// The helper's system prompt replaces Muse's own, 65,000 characters about coding that a one-line answer has no use for. No
// session command carries one, but a host of the request's own takes it as a setting.
const hostArgsOf = (request: MuseRequest): readonly string[] => {
    if (request.policy.sealed !== true) {
        return HOST_ARGS;
    }
    const system = request.spec.systemPrompt?.trim() ?? "";
    return system === "" ? SEALED_ARGS : [...SEALED_ARGS, "-c", `run.system_prompt=${JSON.stringify(system)}`];
};

// Every session runs under `promptUnmatched`, so Muse asks about every shell command off its own allow rules and the
// owner's rulebook answers each (muse-asks.ts).
const APPROVAL_MODE = "promptUnmatched";

// Muse's built-in permission profiles: read-only for a planning phase, the ordinary one for everything else.
const READ_ONLY = ":read-only";
const ORDINARY = ":ask-me";

// After a stop, how long the host gets to settle the turn it was told to interrupt before it is closed regardless.
const ABORT_GRACE_MS = 5_000;

// How long a turn that ended waits to hear whether the steer sent just before its end was taken.
const STEER_WAIT_MS = 2_000;

// The efforts Muse names, in its own spelling; a level outside it is dropped and the model's own default answers.
const EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);

// What a turn's env drops before Muse inherits it: keys only a turn that resolved one may carry, so a daemon-side
// bearer never reaches a turn on another account or endpoint.
const DROPPED_ENV = new Set(["META_API_KEY", "XDG_CONFIG_HOME"]);

// One item the loop's queue holds: a frame a card or a daemon tool pushed, a notification, or the host gone. `at`: where
// the notification ends in the output of a host held outside the daemon.
type Queued =
    | { readonly kind: "frame"; readonly frame: AgentEvent }
    | { readonly kind: "event"; readonly event: MuseEvent; readonly at?: number }
    | { readonly kind: "exit"; readonly reason: string | undefined };

interface TurnLine {
    readonly queue: Queued[];
    readonly wait: ReturnType<typeof idleWait>;
    readonly push: (item: Queued) => void;
    exited: boolean;
}

const turnLine = (): TurnLine => {
    const line: TurnLine = {
        queue: [],
        wait: idleWait(),
        push: (item) => {
            line.queue.push(item);
            if (item.kind === "exit") {
                line.exited = true;
            }
            line.wait.wake();
        },
        exited: false,
    };
    return line;
};

// The turn's MCP servers as the session's own config: every remote mount (the daemon's door, mcp-kind cards) as a
// Streamable HTTP server. Optional, so one that will not start costs that server, not the session.
const mcpServersOf = (request: MuseRequest): Record<string, MuseJson> =>
    Object.fromEntries(
        (request.tools.remote ?? []).map((tool) => [
            tool.name,
            {
                transport: "streamableHttp",
                url: tool.url,
                mode: "optional",
                ...opt("headers", tool.token === undefined ? undefined : { Authorization: `Bearer ${tool.token}` }),
            },
        ]),
    );

const museEnv = async (request: MuseRequest): Promise<Record<string, string>> => {
    const inherited: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (value !== undefined && !DROPPED_ENV.has(key)) {
            inherited[key] = value;
        }
    }
    // The owner stamp every turn workload carries; an unregistered turn (a bench run) has nobody to stamp.
    const stamp = request.spec.conversationId === undefined ? undefined : workloadStamp(request.spec.conversationId);
    const env = { ...inherited, ...request.tools.cliEnv, META_API_KEY: request.credential.apiKey, ...stamp };
    const endpoint = request.credential.endpoint;
    return {
        ...env,
        // Its shell's programs judged by the heavy table, as a Claude Code turn's are.
        ...(await vendorShellEnv(request.tools, env)),
        ...opt("XDG_CONFIG_HOME", endpoint === undefined ? undefined : await museEndpointConfigHome(endpoint)),
    };
};

interface MuseSession {
    readonly sessionId: string;
    readonly model: string | undefined;
    // The efforts Muse's model list says this model takes; absent where the list says nothing.
    readonly efforts?: readonly string[] | undefined;
    // Whether this host opened it fresh, which decides the profile it starts on.
    readonly fresh: boolean;
    // The profile Muse says it stands on; undefined for none.
    readonly profile: string | undefined;
}

// Muse's own list for the key it runs on (model/list): a pick it does not serve falls to its default, which the init
// frame then names. An endpoint's list is the one row its settings wrote, so it is not asked.
const servedModel = async (host: MuseHost, request: MuseRequest): Promise<Pick<MuseSession, "model" | "efforts">> => {
    const requested = request.credential.endpoint?.model ?? (request.spec.model === "" ? undefined : request.spec.model);
    if (request.credential.endpoint !== undefined) {
        return { model: requested };
    }
    // a host that cannot list its models still serves the pick as asked; the turn's own failure says why.
    const list = await host.request("model/list", {}, ModelListSchema).catch(() => undefined);
    const row = list?.models.find((entry) => entry.modelId === requested) ?? list?.models.find((entry) => entry.isDefault) ?? list?.models[0];
    return row === undefined ? { model: requested } : { model: row.modelId, ...opt("efforts", Array.isArray(row.variants) ? row.variants : undefined) };
};

// Resumes the conversation's session where it has one Muse still holds; a session Muse has lost (another sandbox's,
// or one recorded by another loop) opens fresh rather than failing the turn.
const openSession = async (host: MuseHost, request: MuseRequest, readOnly: boolean): Promise<MuseSession> => {
    const config = { mcpServers: mcpServersOf(request) };
    const { model, efforts } = await servedModel(host, request);
    if (request.spec.sessionId !== undefined && request.spec.sessionId !== "") {
        try {
            const resumed = await host.command("session/resume", { sessionId: request.spec.sessionId, excludeItems: true, config }, SessionOpenedSchema);
            if (model !== undefined && resumed.session.modelId !== model) {
                await host.command("session/setModel", { sessionId: resumed.session.sessionId, modelId: model }, AcceptedSchema);
            }
            return { sessionId: resumed.session.sessionId, model: model ?? resumed.session.modelId ?? undefined, efforts, fresh: false, profile: resumed.session.permissionState?.profileId ?? undefined };
        } catch (error) {
            const kind = mspErrorKind(error);
            if (kind !== "sessionNotFound" && kind !== "invalidParams") {
                throw error;
            }
        }
    }
    const started = await host.command(
        "session/start",
        {
            workspaceRoot: request.spec.cwd,
            approvalMode: APPROVAL_MODE,
            config,
            ...opt("modelId", model),
            ...opt("permissionProfile", readOnly ? READ_ONLY : undefined),
        },
        SessionOpenedSchema,
    );
    return { sessionId: started.session.sessionId, model: started.session.modelId ?? model, efforts, fresh: true, profile: started.session.permissionState?.profileId ?? undefined };
};

interface Phase {
    readonly prompt: string;
    readonly images: readonly { readonly mimeType: string; readonly data: string }[];
    readonly planning: boolean;
}

interface Run {
    readonly host: MuseHost;
    readonly request: MuseRequest;
    readonly session: MuseSession;
    readonly line: TurnLine;
    readonly clock: TurnWatchdog;
    readonly asks: Omit<MuseAsks, "posture">;
    readonly channel: (() => SteeringChannel) | undefined;
    // The permission profile the session stands on now, so a phase moves it only when it must.
    profile: string | undefined;
    // What holds the turn's host outside the daemon, where one does.
    readonly held: HeldRun | undefined;
    // Set for a host an earlier daemon started: when what is said into its turn may go to it.
    readonly heardAgain: HeardAgain | undefined;
}

interface HeardAgain {
    /** Its first turn stands as it did, so there is one to steer. */
    readonly started: () => void;
    /** Resolves once the next message may be told. */
    readonly next: () => Promise<void>;
}

// What an earlier daemon told such a host, and this one has to see through, is told while that daemon's past is played,
// where it was told then. Everything after it waits until the turn stands where its host does: steered into a turn that is
// long over there, it would be carried by a prompt that was said without it.
const heardAgain = (held: HeldRun, again: number): HeardAgain => {
    let left = again;
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => (started = resolve));
    return {
        started,
        next: async () => {
            await running;
            if (left > 0) {
                left -= 1;
                return;
            }
            await held.pastPlayed;
        },
    };
};

const inputOf = (text: string, images: Phase["images"]): MuseJson[] => [
    { type: "text", text },
    ...images.map((image) => ({ type: "image", mediaType: image.mimeType, base64Data: image.data })),
];

// Delivers the phase's steering queue into the running turn. A steer Muse refuses (the turn already ended) waits for the
// next turn of the same phase, so the message is delivered rather than dropped. Answers the wait for the steer on its way:
// a turn's end can overtake the refusal of a steer sent just before it.
const pumpSteering = (run: Run, steering: AsyncIterable<string>, turn: () => string | undefined, later: string[]): (() => Promise<void>) => {
    let sending = Promise.resolve();
    void (async () => {
        for await (const text of steering) {
            if (run.heardAgain !== undefined) {
                await run.heardAgain.next();
            }
            const running = turn();
            if (running === undefined) {
                later.push(text);
                continue;
            }
            sending = run.host.command("turn/steer", { sessionId: run.session.sessionId, expectedTurnId: running, input: [{ type: "text", text }] }, AcceptedSchema).then(
                () => undefined,
                () => void later.push(text),
            );
            await sending;
        }
    })();
    return () => sending;
};

// An approval or a question, answered beside the stream so the loop keeps reading while a card waits.
const handleAsks = (run: Run, event: MuseEvent, posture: ReturnType<typeof musePosture>): void => {
    const asks: MuseAsks = { ...run.asks, posture };
    if (event.method === "approval/requested" && event.params.sessionId === run.session.sessionId) {
        void answerApproval(asks, event.params);
    } else if (event.method === "approval/updated" && event.params.sessionId === run.session.sessionId) {
        void answerApprovalStage(asks, event.params);
    } else if (event.method === "userInput/requested" && event.params.sessionId === run.session.sessionId) {
        void answerQuestions(asks, event.params);
    }
};

type Pulled = Queued | typeof SETTLED | typeof EXPIRED;

// The same pull, with the run told as the turn is done with each of Muse's notifications (agent/run/held/held-position.ts).
const followed = (held: HeldRun, pull: () => Promise<Pulled>): typeof pull => {
    const events = held.follow({ next: async () => ({ done: false, value: await pull() }) }, (next) => ({
        at: typeof next === "object" && next.kind === "event" ? next.at : undefined,
    }));
    return async () => (await events.next()).value;
};

// Why the loop stopped reading before the turn's own terminal: a deadline, or the host gone. A stop the person asked for
// says nothing more; everything else says what happened, a silent host coded as an outage so auto-resume re-runs it.
const stopFrames = (run: Run, next: Pulled): AgentEvent[] => {
    if (run.request.signal.aborted) {
        return [];
    }
    if (next === EXPIRED) {
        return [expiredFrame(run.clock, (why) => `Muse Code timed out: ${why}. It was stopped; send again to carry on.`)];
    }
    const reason = next !== SETTLED && next.kind === "exit" ? next.reason : undefined;
    return [{ kind: "error", message: reason ?? "Muse Code exited mid-turn." }];
};

// The watchdog held while a tool call runs: a long build is Muse working, not Muse gone quiet.
const trackTools = (running: Map<string, () => void>, clock: TurnWatchdog, event: MuseEvent): void => {
    if ((event.method !== "item/started" && event.method !== "item/completed") || event.params.item.kind !== "toolCall") {
        return;
    }
    const { itemId, status } = event.params.item;
    if (event.method === "item/completed") {
        running.get(itemId)?.();
        running.delete(itemId);
    } else if (status === "inProgress" && !running.has(itemId)) {
        running.set(itemId, clock.hold());
    }
};

// The turn's own terminal: what it spent, then its failure where it failed.
function* terminalFrames(state: MuseStreamState, end: Extract<MuseEvent, { method: "turn/completed" }>["params"]): Generator<AgentEvent> {
    const usage = museUsageFrame(state, end.durationMs);
    if (usage !== undefined) {
        yield usage;
    }
    if (end.terminal === "failed") {
        yield museFailureFrame(end.error ?? { kind: "unknown", message: end.reason ?? "Muse Code's turn failed.", retryable: false }, state.retried);
    }
}

// Muse answers this off what it already heard, so a host that takes longer is not going to.
const ALLOWANCE_WAIT_MS = 2_000;

// What the plan has left as the turn ends. Muse says a change on its own a moment later than the turn's end, when this
// host is already closing, so a turn of one answer would never hear it (Muse Code 1.5.4, 2026-12-23).
async function* allowanceFrames(host: MuseHost): AsyncGenerator<AgentEvent> {
    try {
        const { usage } = await withDeadline(() => host.request("usage/read", {}, UsageAnswerSchema), ALLOWANCE_WAIT_MS);
        if (usage !== undefined) {
            yield { kind: "allowance_usage", groups: musePlanGroups(usage) };
        }
    } catch {
        // a host that will not say leaves the account's last reading standing; the turn itself is done
    }
}

const startTurn = async (run: Run, text: string, images: Phase["images"]): Promise<string> => {
    // Forwarded where Muse names the tier and the model takes it; otherwise the model's own default answers.
    const requested = run.request.spec.effort;
    const offered = run.session.efforts === undefined || (requested !== undefined && run.session.efforts.includes(requested));
    const effort = requested !== undefined && EFFORTS.has(requested) && offered ? requested : undefined;
    const started = await run.host.command(
        "turn/start",
        { sessionId: run.session.sessionId, input: inputOf(text, images), ...opt("reasoningEffort", effort) },
        TurnStartedAnswerSchema,
    );
    return started.turnId;
};

// One turn/start and everything up to its terminal, its frames streamed as they arrive; whether it ended completed.
async function* runTurn(run: Run, text: string, images: Phase["images"], state: MuseStreamState, posture: ReturnType<typeof musePosture>): AsyncGenerator<AgentEvent, boolean> {
    const turnId = await startTurn(run, text, images);
    state.turnId = turnId;
    run.heardAgain?.started();
    const running = new Map<string, () => void>();
    const interrupt = (): void => {
        // an interrupt refused is a turn already over; the deadline or the close ends it regardless.
        void run.host.command("turn/interrupt", { sessionId: run.session.sessionId, turnId }, AcceptedSchema).catch(() => undefined);
    };
    // A stop that came while the turn was being started is delivered now that there is a turn to stop.
    const unwatch = whenAborted(run.request.signal, interrupt);
    const watched = watchedPull({
        take: () => run.line.queue.shift(),
        settled: () => run.line.exited && run.line.queue.length === 0,
        clock: run.clock,
        wait: run.line.wait,
        until: () => (run.request.signal.aborted ? Date.now() + ABORT_GRACE_MS : undefined),
    });
    const pull = run.held === undefined ? watched : followed(run.held, watched);
    try {
        for (let next = await pull(); ; next = await pull()) {
            if (next === EXPIRED || next === SETTLED || next.kind === "exit") {
                interrupt();
                yield* stopFrames(run, next);
                return false;
            }
            if (next.kind === "frame") {
                yield next.frame;
                continue;
            }
            const event = next.event;
            trackTools(running, run.clock, event);
            handleAsks(run, event, posture);
            if (event.method === "turn/retryScheduled" && event.params.turnId === turnId) {
                // Muse is waiting out its own backoff: silence until then is not a hang.
                run.clock.extendPast(Date.now() + event.params.retryDelayMs);
            }
            yield* museFrames(event, { cwd: run.request.spec.cwd }, state);
            if (event.method === "turn/completed" && event.params.turnId === turnId) {
                yield* allowanceFrames(run.host);
                yield* terminalFrames(state, event.params);
                return event.params.terminal === "completed";
            }
        }
    } finally {
        unwatch();
        for (const release of running.values()) {
            release();
        }
    }
}

// Moves the session onto the profile a phase needs; experimental on the wire, so a host that refuses it leaves the
// session where it is and the phase's approvals still answer by its posture.
const standOn = async (run: Run, profile: string): Promise<void> => {
    if (run.profile === profile) {
        return;
    }
    await run.host.command("session/setPermissionProfile", { sessionId: run.session.sessionId, profileId: profile }, AcceptedSchema);
    run.profile = profile;
};

// Whether nothing may change while this runs: a planning phase, or a sealed request.
const readsOnly = (request: MuseRequest, planning: boolean): boolean => planning || request.policy.sealed === true;

// The profile a session stands on as it opens: a helper's host is read-only throughout, a fresh session took the one it
// asked for. A held host's is the one Muse says. One that was asked for none stands on none, and there Muse has a model of
// its own approve what it would ask about (Muse Code 1.5.5, 2026-12-31): with no daemon there, a call the owner's rules
// hold would run on that model's word.
const openingProfile = (request: MuseRequest, session: MuseSession, planning: boolean, held: HeldRun | undefined): string | undefined => {
    if (held !== undefined) {
        return session.profile;
    }
    return request.policy.sealed === true || (planning && session.fresh) ? READ_ONLY : ORDINARY;
};

// One phase: its turn, then a turn for each steer that arrived after the last one ended; returns what a plan needs.
async function* runPhase(run: Run, phase: Phase): AsyncGenerator<AgentEvent, PlanPhaseResult> {
    const stands = standOn(run, readsOnly(run.request, phase.planning) ? READ_ONLY : ORDINARY);
    // the profile switch is experimental on the wire; refused, the phase's posture still answers every approval, except
    // under a host that goes on without the daemon, which would not ask for one (openingProfile): that one is told nothing.
    await (run.held === undefined ? stands.catch(() => undefined) : stands);
    const posture = musePosture(run.request.policy.permissionMode, readsOnly(run.request, phase.planning));
    const state = museStreamState({ holdMessages: phase.planning, outlives: run.held !== undefined });
    const steering = run.channel?.();
    const later: string[] = [];
    const steersSettled = steering === undefined ? undefined : pumpSteering(run, steering.steering, () => state.turnId, later);
    let completed = false;
    try {
        let text = phase.prompt;
        let images = phase.images;
        for (;;) {
            completed = yield* runTurn(run, text, images, state, posture);
            state.turnId = undefined;
            if (!completed || run.request.signal.aborted) {
                break;
            }
            if (steersSettled !== undefined) {
                await within(steersSettled, STEER_WAIT_MS, undefined);
            }
            const next = later.splice(0);
            if (next.length === 0) {
                break;
            }
            text = next.join("\n\n");
            images = [];
        }
    } finally {
        steering?.close();
    }
    return { sessionId: run.session.sessionId, planText: state.planText, errored: !completed };
}

// Muse honours every permission mode itself except the approval card between a plan and its execution, which the shared
// plan loop owns: this is that loop's view of Muse, not its capability row.
const PLAN_LOOP = { permissions: "plan" } as const;

// A turn: its one phase (a helper's one question included), or a plan and what was approved of it.
async function* turnPhases(run: Run): AsyncGenerator<AgentEvent> {
    const attached = await loadAttachments(run.request.spec, true);
    const prompt = withFileNote(run.request.spec.prompt, [...attached.files, ...attached.unread]);
    yield* planMode(
        PLAN_LOOP,
        run.request,
        () => ({
            prompt: PLAN_PREAMBLE + withFileNote(run.request.spec.prompt, [...attached.files, ...attached.pictures]),
            plan: (planPrompt) => runPhase(run, { prompt: planPrompt, images: [], planning: true }),
            async *execute(_sessionId, phasePrompt) {
                // Moves the mode as the Claude loop's approval does, so the composer's chip follows the turn out of planning.
                yield { kind: "mode", mode: POST_PLAN_MODE };
                return yield* runPhase(run, { prompt: phasePrompt, images: [], planning: false });
            },
        }),
        () => runPhase(run, { prompt, images: attached.images, planning: false }),
        // What the checks found as the turn ends rides one more phase of the same session (ending-checks.ts).
        { followUp: (note) => runPhase(run, { prompt: note, images: [], planning: false }), editChecks: MUSE.editChecks },
    );
}

interface MuseAgentOptions {
    readonly open?: MuseHostOpener;
    readonly binary?: () => Promise<string | undefined>;
    readonly timeouts?: TurnTimeouts;
}

export const createMuseAgent = (options: MuseAgentOptions = {}) => {
    const open = options.open ?? openMuseHost;
    const binaryOf = options.binary ?? museCli;
    const timeouts = options.timeouts ?? DEFAULT_TURN_TIMEOUTS;
    async function* runMuseAgent(request: MuseRequest): AsyncGenerator<AgentEvent> {
        const binary = await binaryOf();
        if (binary === undefined) {
            yield { kind: "error", message: MUSE_CLI_MISSING, own: true };
            yield { kind: "done" };
            return;
        }
        const planning = request.policy.permissionMode === "plan";
        const { gate, taint, release } = vendorTurnGate(request);
        const clock = turnWatchdog(turnTimeoutsFor(timeouts, request.spec));
        const line = turnLine();
        const held = heldProcessOf(request.spec);
        const before = pastOf(held);
        const pushFrame = (frame: AgentEvent): void => {
            held?.aside(frame);
            line.push({ kind: "frame", frame });
        };
        const detach = request.hooks.relay?.attach({ push: pushFrame, hold: clock.hold, guard: { gate, taint }, ...opt("written", held === undefined ? undefined : () => held.written()) });
        const anchor = request.spec.isolation?.anchor;
        let host: MuseHost | undefined;
        try {
            host = await open({
                binary,
                args: hostArgsOf(request),
                env: await museEnv(request),
                ...opt("namespace", anchor === undefined ? undefined : { pid: anchor.pid, cwd: anchor.cwd, ...opt("namespace", anchor.namespace) }),
                ...opt("spawnDepth", request.spec.spawnDepth),
                ...opt("held", held),
            });
            const live = host;
            live.listen((notification) => {
                const event = readMuseEvent(notification);
                // Where a model call begins matters to a held host's stream alone (muse-stream.ts takenBack).
                if (event !== undefined && (held !== undefined || event.method !== "turn/modelAttemptStarted")) {
                    line.push({ kind: "event", event, ...opt("at", endOf(notification)) });
                }
            });
            void live.exited.then((reason) => line.push({ kind: "exit", reason }));
            const session = await openSession(live, request, planning);
            yield { kind: "session", sessionId: session.sessionId };
            if (session.model !== undefined) {
                yield { kind: "init", model: session.model };
            }
            const run: Run = {
                host: live,
                request,
                session,
                line,
                clock,
                channel: request.spec.steering === undefined ? undefined : steeringRelay(request.spec.steering),
                profile: openingProfile(request, session, planning, held),
                held,
                heardAgain: held === undefined || before === undefined ? undefined : heardAgain(held, before.again.length),
                asks: {
                    host: live,
                    sessionId: session.sessionId,
                    gate,
                    person: personOfTurn(request),
                    push: pushFrame,
                    hold: clock.hold,
                    verdicts: new Map(before?.verdicts),
                    decided: held === undefined ? undefined : new Set(before?.decided),
                },
            };
            yield* turnPhases(run);
        } catch (error) {
            if (!request.signal.aborted) {
                yield { kind: "error", message: `Muse Code: ${errorMessage(error)}` };
            }
        } finally {
            detach?.();
            // the turn is over; a host that will not close cleanly is killed by close's own escalation.
            await host?.close().catch(() => undefined);
            release();
        }
        // Frames a card pushed after the last pull (its resolution) still belong to this turn.
        for (const item of line.queue.splice(0)) {
            if (item.kind === "frame") {
                yield item.frame;
            }
        }
        yield { kind: "done" };
    }
    return (request: MuseRequest): AsyncGenerator<AgentEvent> => {
        const frames = runMuseAgent(request);
        return heldProcessOf(request.spec)?.pulled(frames, request.signal) ?? frames;
    };
};

