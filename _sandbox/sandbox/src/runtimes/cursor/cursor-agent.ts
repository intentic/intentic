import { CURSOR } from "@intentic/sandbox-contract/models/agent-runtimes";
import { vendorShellEnv } from "../../agent/run/vendor-shell-env.js";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { AgentOptions, InteractionUpdate, McpServerConfig as CursorMcpServer, ModelSelection, SDKCustomTool, SendOptions } from "@cursor/sdk";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { Logger } from "pino";
import { whenAborted } from "@intentic/base/async";
import { type SteeringChannel, steeringRelay } from "../../agent/checkpoints/agent-steering.js";
import { cursorLimitFrame, cursorRunErrorFrame, refusesAccount, SdkCodeSchema } from "./turn/cursor-failures.js";
import type { AgentRequest, CursorCredential } from "../../agent/providers/agent-request.js";
import { EventQueue } from "../../agent/run/event-queue.js";
import { type HeldRun, heldProcessOf } from "../../agent/run/held/held-run.js";
import { endOf } from "../../agent/run/held/said-lines.js";
import { splitAttachments, withFileNote } from "../../sessions/vocabulary/attachment-note.js";
import { PLAN_PREAMBLE, planMode } from "../decorators/plan-mode.js";
import { vendorTurnGate } from "../decorators/vendor-gate.js";
import type { CursorCatalog } from "./models/cursor-catalog.js";
import { createCursorEventMapper } from "./cursor-events.js";
import { kitNoted, noteTurn } from "./cursor-held.js";
import { type HeldHooks, heldHooks as hooksOutliving } from "./cursor-held-hooks.js";
import { heldHost } from "./cursor-held-host.js";
import { type CursorDelta, type CursorHost, type CursorRunHandle, type CursorSession, inProcessHost, namespacedHost, type NamespacedHostInput } from "./cursor-host.js";
import { type CursorHookService, GATE_HOOKS, LIST_HOOKS } from "./cursor-hooks.js";
import { opt } from "../../opt.js";
import { selectionFor } from "./models/cursor-models.js";
import { CURSOR_SDK_MISSING, cursorSdk, cursorSdkEntry } from "./cursor-sdk.js";
import { cursorMcpServers, TOOLS_WITHHELD, turnCustomTools } from "./cursor-tools.js";
import { cursorOwner } from "./turn/cursor-approvals.js";
import { type CursorSkills, NO_SKILLS, projectKit, takenKit } from "./turn/cursor-skills.js";
import { hookTurn } from "./turn/cursor-hook-turn.js";
import { cursorToolsOption, listedMcpServers } from "./turn/cursor-tool-list.js";
import { cursorCommands, type CursorCommand, expandCursorCommand } from "./cursor-commands.js";
import type { TurnShield } from "../../privacy/privacy-shield.js";
import {
    CURSOR_SHIELD_NOTE,
    createEventRestorer,
    instructionRefusal,
    SHIELD_WITHHELD,
    shieldedCustomTools,
    projectMcp,
    shieldedSession,
    UnmaskedMessage,
} from "./cursor-shield.js";

// Cursor provider adapter: same AgentRequest-in/AgentEvent-out seam as createCodexAgent/createOpenCodeAgent/runPiAgent,
// over @cursor/sdk's local agent runtime. The loop runs in this process, so the daemon's own functions can be tools; the
// SDK agent itself runs here too, except for a turn anchored in a mount namespace, whose agent runs in a runtime process
// born there (cursor-host.ts) and reaches those same tools back over its channel. Reads only the delta stream from
// `send({ onDelta })`, not the overlapping `run.stream()`.
//
// A turn whose agent outlives the daemon (agent/run/held) has that process outside the daemon, wherever it works
// (cursor-held-host.ts), and each delta goes through the turn's queue as it came: what is drawn and how far into the
// agent's words that is move together.

export interface CursorAgentDeps {
    readonly catalog: CursorCatalog;
    readonly hooks: CursorHookService;
    readonly logger: Logger;
    // How the runtime process of an anchored or a held turn is started; a suite stands in for the process here.
    readonly runtime?: Pick<NamespacedHostInput, "spawn" | "command">;
}

// Grace period for a cancel to unwind Cursor's tool calls before frames stop; a request, not a kill.
const CANCEL_GRACE_MS = 5_000;

// How long a phase waits for its first delta before calling the run stalled. Bounds the opening only: once deltas flow,
// a silent gap is a tool call running long, and a cap there would end working turns.
export const FIRST_DELTA_MS = 5 * 60_000;

// Coded like a 5xx so the outage breaker queues the turn and resumes it on its own session, rather than stranding it.
const CURSOR_STALLED = "Cursor took the turn and then sent nothing at all; treating the provider as unavailable.";

// An account the server does not let replace Cursor's base prompt: `systemPrompt` is entitlement-gated, and an account
// without it is refused with an InvalidArgument naming --system-prompt on its first send (options.d.ts). Thrown out of
// the turn so it is run again on the append path; `agentId` is the agent the refused send opened, resumed by the retry.
class SystemPromptRefused extends Error {
    agentId: string | undefined;
}

// Whether a failed send is that refusal: the only failure that names the flag.
const refusesSystemPrompt = (message: string | undefined): boolean => message !== undefined && /system[-_ ]?prompt/i.test(message);

// Throws SystemPromptRefused when a send that carried the replacement failed before Cursor said anything, naming it.
const refusedReplacement = (
    replacing: boolean,
    sawDelta: boolean,
    sendError: unknown,
    result: { readonly status?: string; readonly error?: { readonly message?: string } } | undefined,
): void => {
    if (!replacing || sawDelta) {
        return;
    }
    const failure = sendError instanceof Error ? sendError.message : result?.status === "error" ? result.error?.message : undefined;
    if (refusesSystemPrompt(failure)) {
        throw new SystemPromptRefused(failure);
    }
};

const nonBlank = (text: string | undefined): string | undefined => (text === undefined || text.trim() === "" ? undefined : text);

// The account an entitlement is remembered for: its key, hashed, since the key itself is a credential.
const accountOf = (apiKey: string): string => createHash("sha256").update(apiKey).digest("hex").slice(0, 16);

// The turn's folder as this process reads it, which is the tree Cursor opens: an anchored turn's as its namespace sees it.
const treeOf = ({ spec }: AgentRequest): string => {
    const anchor = spec.isolation?.anchor;
    return anchor === undefined ? spec.cwd : join("/proc", String(anchor.pid), "root", spec.cwd);
};

// The instructions of a turn: what replaces Cursor's base prompt, and what is appended to it.
interface Told {
    readonly replace: string | undefined;
    readonly append: string | undefined;
}

// What a turn says to Cursor: the project's own commands (cursor-commands.ts), read off the tree Cursor opens, with a
// message that opens with one sent as its text; and the instructions. The
// owner's replacement rides `systemPrompt` where the account may replace Cursor's base and folds onto the append with the
// rest where it may not, the append being the seam every account reaches. A sealed request has neither: its system
// prompt rides in front of its words (sealedOptions).
const turnWords = async (
    request: AgentRequest<CursorCredential>,
    replacing: boolean,
): Promise<{ readonly commands: readonly CursorCommand[]; readonly words: string; readonly told: Told }> => {
    if (request.policy.sealed === true) {
        const system = nonBlank(request.spec.systemPrompt);
        return { commands: [], words: system === undefined ? request.spec.prompt : `${system}\n\n${request.spec.prompt}`, told: { replace: undefined, append: undefined } };
    }
    const commands = await cursorCommands(treeOf(request));
    const replace = nonBlank(request.spec.systemPrompt);
    const append = nonBlank(request.spec.systemAppend);
    const told = replacing ? { replace, append } : { replace: undefined, append: nonBlank([replace, append].filter((part) => part !== undefined).join("\n\n")) };
    return { commands, words: expandCursorCommand(request.spec.prompt, commands), told };
};

// Maps everything the SDK can throw to the coded error frames auto-resume/reconnect already key off, matched by the
// SDK's exported error classes, not message text (which is not public API).
const codedError = async (error: unknown, sdk: Awaited<ReturnType<typeof cursorSdk>>): Promise<Extract<AgentEvent, { kind: "error" }>> => {
    const message = error instanceof Error && error.message !== "" ? error.message : "The Cursor turn failed.";
    if (error instanceof UnmaskedMessage) {
        return { kind: "error", message, code: "privacy-unshielded" };
    }
    // Before the classes: the refusal arrives under the SDK's catch-all class, and an account refused outright must be
    // filed against the account (classify-failure.ts) rather than go out bare and be placed on again.
    if (refusesAccount(SdkCodeSchema.safeParse(error).data?.code, message)) {
        return { kind: "error", message, code: "account-not-entitled" };
    }
    if (sdk === undefined) {
        return { kind: "error", message };
    }
    // An HTTP 429: a spent allowance only where its code or words show one, else a throttle (cursor-failures.ts).
    if (error instanceof sdk.RateLimitError) {
        return cursorLimitFrame(message, SdkCodeSchema.safeParse(error).data?.code);
    }
    if (error instanceof sdk.AuthenticationError) {
        // Not subscription-required: account is connected, the key stopped working; fix is re-signing the same row.
        return { kind: "error", message: `${message} Connect your Cursor account again in Sandbox ▸ Agent.` };
    }
    if (error instanceof sdk.AgentBusyError) {
        return { kind: "error", message, code: "agent-busy" };
    }
    if (error instanceof sdk.AgentNotFoundError) {
        // This machine lost the named agent (store cleared, a rebuild); client drops it, next send opens fresh.
        return { kind: "error", message, code: "session-not-found" };
    }
    // UnknownAgentError is deliberately not matched above: it is the SDK's catch-all for any error it cannot classify
    // (its converter ends in `new UnknownAgentError(message)`), not "unknown agent". Coding it session-not-found hid
    // real failures as a silently dropped session, the wedged "already has active run" among them.
    if (error instanceof sdk.NetworkError) {
        return { kind: "error", message, code: "provider-outage" };
    }
    return { kind: "error", message };
};

// A sealed request's agent (agent-request.ts `policy.sealed`): its prompt is everything the model reads, so no tool is
// offered, no MCP server or custom tool mounted, and no setting source read, the command gate's included, since nothing
// can run for it to gate. An empty allowlist rather than a denylist: an unknown tool name in disallowedTools makes
// Agent.create reject outright.
const sealedOptions = (model: ModelSelection, apiKey: string, cwd: string): AgentOptions => ({
    model,
    apiKey,
    tools: [],
    local: { cwd, settingSources: [] },
});

// Ends one phase's drain without ending the turn's queue: a plan turn runs two phases, and the tools that push into it
// were bound to it once, when the agent was created. `at`, as below, for one an answer of the agent's ended.
class PhaseEnd {
    constructor(readonly at: number | undefined) {}
}

// A delta of an agent that outlives the daemon, which ends at `at` in all it said (agent/run/held/held-position.ts).
class HeardDelta {
    constructor(
        readonly update: InteractionUpdate,
        readonly at: number | undefined,
    ) {}
}
type PhaseItem = AgentEvent | PhaseEnd | HeardDelta;

// The queue, with the run told as the turn is done with each of the agent's messages.
const followed = (held: HeldRun, queue: EventQueue<PhaseItem>): AsyncIterable<PhaseItem> => ({
    [Symbol.asyncIterator]: () => held.follow(queue[Symbol.asyncIterator](), (item) => ({ at: item instanceof PhaseEnd || item instanceof HeardDelta ? item.at : undefined })),
});

// Cursor's `plan` mode is read-only by the runtime's own enforcement; `agent` is the full toolbox. Every other posture
// this repo asks for collapses onto `agent`: finer approvals are the command rulebook's job, not a mode.
const modeFor = (planning: boolean): "plan" | "agent" => (planning ? "plan" : "agent");

// Mid-turn injection rides the live Run, not the prompt, so the pump waits for the handle `send` resolves rather than
// racing it. `complete_delivered` and `queued` transfer ownership. Any other answer (`revert_to_followup`, a refused steer, a
// run with no `steer` at all) hands the message back, and the relay has already let it go, so the pump keeps it and the
// phase sends it as an ordinary follow-up once the run settles: the SDK's own instruction, and what Codex does with a
// steer its app-server refuses. `Run.steer` is declared optional by the SDK, so CursorRunHandle carries it optionally
// too.

// Best-effort: the phase ends on its own timer, so a cancel the SDK refuses is only worth a trace.
const cancelRun = async (started: Promise<CursorRunHandle | undefined>, logger: Logger): Promise<void> => {
    const handle = await started;
    try {
        await handle?.cancel();
    } catch (error) {
        logger.debug({ err: error }, "cursor: run cancel refused");
    }
};

// Answers, once the channel closes, every message the run handed back, in the order they were typed. The first `again` of
// them an earlier daemon steered this very run with, so they are asked about whatever became of it since, and answered as
// they were then.
const steerInto = async (
    started: Promise<CursorRunHandle | undefined>,
    channel: SteeringChannel,
    settled: () => boolean,
    logger: Logger,
    again: number,
): Promise<readonly string[]> => {
    const handedBack: string[] = [];
    let before = again;
    for await (const text of channel.steering) {
        const run = await started;
        before -= 1;
        // A run that has already settled can take nothing, so it is not asked. On a shielded turn the run masks what it
        // is steered with (shieldedSession), and a message it could not mask is refused here and handed back.
        const outcome = settled() && before < 0
            ? undefined
            : await run?.steer?.(text).catch((error: unknown) => {
                  logger.warn({ err: error }, "cursor: steering message rejected by the run");
                  return undefined;
              });
        // `queued` transfers ownership too: the server already holds the text as a follow-up, and a resend would send it
        // twice. Only a run that took nothing hands it back.
        if (outcome === undefined || outcome === "revert_to_followup") {
            handedBack.push(text);
        }
    }
    return handedBack;
};

// Said when a turn carries a tool list but the hooks that hold Cursor to it are not in place: past the built-in tools its
// header restricts, nothing would check a narrowed shell command or an MCP server's tool against the list.
const CURSOR_LIST_HOOKS_MISSING =
    "This turn may use only some tools, and the hooks that hold Cursor to that list are not installed in this sandbox, so it was not started. Restart the sandbox to reinstall them.";

// What holds the turn's agent outside the daemon, and what its hooks go by; undefined for a turn that runs as it always did.
interface Outliving {
    readonly held: HeldRun;
    readonly hooks: HeldHooks;
}

// A call an agent makes while no daemon is there is kept from running by the hooks alone, so without them it is not left on its
// own. One an earlier daemon left may be gone on with before this one's boot got to its hooks.
const outliving = async (request: AgentRequest, { hooks, logger }: CursorAgentDeps): Promise<Outliving | "given-up" | undefined> => {
    const held = request.policy.sealed === true ? undefined : heldProcessOf(request.spec);
    if (held === undefined) {
        return undefined;
    }
    const { takeover } = held;
    if (takeover !== undefined) {
        await hooks.start().catch((error: unknown) => logger.warn({ err: error }, "cursor command gate not started"));
    }
    if (!(await hooks.covers(GATE_HOOKS))) {
        logger.warn(
            { conversationId: request.spec.conversationId, taken: takeover !== undefined },
            "held agents: Cursor's hooks are not in place, so nothing would hold this turn's calls back while no daemon is there; it runs under the daemon and ends with it",
        );
        if (takeover !== undefined) {
            held.giveUp();
            return "given-up";
        }
        return undefined;
    }
    return { held, hooks: hooksOutliving(held, takeover?.past.hookKey ?? hooks.mint()) };
};

// What a Cursor turn is handed beside its request, worked out where the turn is planned (cursor-provider.ts).
export interface CursorTurnExtras {
    readonly skills?: CursorSkills;
}

// The plan card, run by the daemon's two phases with Cursor's own read-only plan mode under the first: Cursor has no
// approval step of its own between a plan and its execution, whatever its row says about the other modes.
const PLAN_EMULATED = { permissions: "plan" } as const;

// Said when the shield reads a turn but its hooks into Cursor are not in place (cursor-hooks.ts could not write the
// hooks file, or another daemon took it): with no hook in front of a read, a turn would run unread past its prompt.
const CURSOR_HOOKS_MISSING =
    "The privacy shield could not read this turn: its hooks into Cursor are not installed in this sandbox, so Cursor's file reads and commands would go to Cursor unchecked. Restart the sandbox to reinstall them, or let Cursor read this conversation as it is.";

// A shielded turn's opening (cursor-shield.ts): refused when the shield's hooks are not in place, or when the rules
// Cursor loads itself hold personal data; otherwise the instructions as the model may read them, masked while the
// shield masks, with the note that tells the model what a token is and where its tools stand. The prompt is not masked
// here: every message the turn sends is masked by its session (shieldedSession).
const shieldedStart = async (
    shield: TurnShield,
    request: AgentRequest<CursorCredential>,
    told: Told,
): Promise<
    | { readonly refused: Extract<AgentEvent, { kind: "error" }> }
    | (Told & {
          readonly masking: boolean;
          // The project's MCP servers through the masking proxy, or `withhold`: the project's settings not loaded at all.
          readonly project: Awaited<ReturnType<typeof projectMcp>>;
      })
> => {
    try {
        const root = treeOf(request);
        const instructions = await instructionRefusal(shield, root, "Cursor");
        if (instructions !== undefined) {
            return { refused: { kind: "error", code: "privacy-instructions", message: instructions, own: true } };
        }
        const masking = await shield.masking();
        const own = told.append === undefined ? undefined : await shield.mask(told.append, "instructions");
        const replace = told.replace === undefined ? undefined : await shield.mask(told.replace, "instructions");
        const append = masking ? (own === undefined ? CURSOR_SHIELD_NOTE : `${own}\n\n${CURSOR_SHIELD_NOTE}`) : own;
        return { replace, append, masking, project: await projectMcp(shield, root) };
    } catch (error) {
        const message = `The privacy shield could not read this turn, so it was not sent to Cursor. ${error instanceof Error ? error.message : ""}`.trim();
        return { refused: { kind: "error", code: "privacy-unshielded", message, own: true } };
    }
};

// Every MCP server the turn mounts, reached through the privacy shield's masking proxy instead (gateway/mcp-route.ts);
// its own headers ride along, so the server sees the bearer it always did.
const proxiedMcpServers = async (servers: Record<string, CursorMcpServer>, shield: TurnShield): Promise<Record<string, CursorMcpServer>> =>
    Object.fromEntries(
        await Promise.all(
            Object.entries(servers).map(async ([name, server]) => [name, "url" in server ? { ...server, url: await shield.mcpUrl(server.url) } : server] as const),
        ),
    );

// A shielded turn's opening, once the shield let it through.
type ShieldedOpening = Exclude<Awaited<ReturnType<typeof shieldedStart>>, { readonly refused: unknown }>;

// What a turn's agent options are built from beyond its request.
interface TurnOptionsInput {
    readonly request: AgentRequest<CursorCredential>;
    readonly selection: ModelSelection;
    readonly systemPrompt: string | undefined;
    readonly shield: TurnShield | undefined;
    readonly shielded: ShieldedOpening | undefined;
    readonly list: readonly string[] | undefined;
    readonly customTools: Record<string, SDKCustomTool>;
    readonly mcpServers: Record<string, CursorMcpServer>;
    // Workspace roots beyond the cwd, which Cursor loads skills and rules from too (cursor-skills.ts).
    readonly dirs: readonly string[];
    readonly logger: Logger;
}

// The agent's options for one turn.
const turnOptions = async (input: TurnOptionsInput): Promise<AgentOptions> => {
    const { request, shield, shielded, list, customTools, mcpServers } = input;
    if (request.policy.sealed === true) {
        return sealedOptions(input.selection, request.credential.apiKey, request.spec.cwd);
    }
    // Cursor starts the project's own MCP servers with its project settings, unproxied: each is given again under its
    // name through the proxy, or, where one can't be, the project's settings are not loaded on this turn at all.
    const project = shielded?.project;
    const withheldProject = project !== undefined && "withhold" in project;
    if (withheldProject) {
        input.logger.warn(
            { servers: project.withhold },
            "cursor: the project's MCP servers can't all be reached through the privacy shield, so its project settings are not loaded on this turn",
        );
    }
    // Cursor loads the project's hooks and MCP servers with its project settings, and what the owner has not approved in this
    // form, or the turn's role may not run, is not loaded (agent/run/harness/settings-hook-gate.ts withCursorHookGate), so
    // neither is the rest.
    const heldHooks = request.policy.settingsHooks?.held === true;
    if (heldHooks) {
        input.logger.warn("cursor: the project's hooks or MCP servers are held, so its project settings are not loaded on this turn");
    }
    const projectServers = project !== undefined && "servers" in project && !heldHooks ? project.servers : {};
    return {
        model: input.selection,
        apiKey: request.credential.apiKey,
        // Not persisted on the agent, so every turn passes it again (options.d.ts).
        ...opt("systemPrompt", input.systemPrompt),
        // Deny-wins with the withheld list below (options.d.ts): a tool must be on the list and not withheld.
        ...opt("tools", list === undefined ? undefined : cursorToolsOption(list)),
        disallowedTools: shielded?.masking === true ? [...TOOLS_WITHHELD, ...SHIELD_WITHHELD] : [...TOOLS_WITHHELD],
        local: {
            cwd: request.spec.cwd,
            ...opt("dirs", input.dirs.length > 0 ? [...input.dirs] : undefined),
            // mdm carries the command gate (cursor-hooks.ts); user is skipped, it also reads this daemon's Claude
            // settings; project is skipped on a shielded turn whose MCP servers can't be proxied, and while its hooks or
            // servers are held.
            settingSources: withheldProject || heldHooks ? ["mdm"] : ["mdm", "project"],
            customTools: shield === undefined ? customTools : shieldedCustomTools(customTools, shield),
            // Every `Task` child is sent the same tool headers as the main loop (the list, and the tools withheld
            // above), which without this it is not: a child keeps its own curated toolset.
            subagentInherit: {},
        },
        mcpServers: shield === undefined ? mcpServers : { ...projectServers, ...(await proxiedMcpServers(mcpServers, shield)) },
    };
};

// How one send of a phase ended, and the steering messages its run handed back, known once the phase's channel closes.
interface PhaseOutcome {
    readonly errored: boolean;
    readonly planText: string | undefined;
    readonly handedBack: Promise<readonly string[]>;
}

export const createCursorAgent = (deps: CursorAgentDeps) => {
    // Forwards one phase of the turn's queue; the caller emits `done` once, since a plan turn runs two of these.
    // While planning, the assistant's prose is captured, not streamed, becoming the plan text.
    async function* runPhase(
        agent: CursorSession,
        request: AgentRequest,
        queue: EventQueue<PhaseItem>,
        prompt: string,
        selection: ModelSelection | undefined,
        planning: boolean,
        channel: SteeringChannel | undefined,
        force: boolean,
        shield: TurnShield | undefined,
        replacing: boolean,
        held: HeldRun | undefined,
    ): AsyncGenerator<AgentEvent, PhaseOutcome> {
        const mapper = createCursorEventMapper(request.spec.cwd, planning);
        // Tokens the model writes, read back before the transcript shows them; absent while the shield reads nothing.
        const restorer = shield === undefined ? undefined : createEventRestorer(shield.restore);
        let sawDelta = false;
        const shown = (update: InteractionUpdate): AgentEvent[] => mapper.map(update).flatMap((frame) => (restorer === undefined ? [frame] : restorer.map(frame)));
        const options: SendOptions = {
            mode: modeFor(planning),
            ...(selection !== undefined ? { model: selection } : {}),
            // Only `force` rides the per-send `local`; custom tools not named here fall back to the agent's own.
            ...(force ? { local: { force: true } } : {}),
            // Mapped where it arrives rather than where it is read: the drain below can be parked on a tool handler,
            // and what the mapper captures is read the moment the phase ends.
            onDelta: ({ update, at }: CursorDelta) => {
                sawDelta = true;
                if (held !== undefined) {
                    queue.push(new HeardDelta(update, at));
                    return;
                }
                for (const frame of shown(update)) {
                    queue.push(frame);
                }
            },
        };

        // Once per phase, however many of the three ways to end one fire; a second sentinel would end the next phase
        // before it had streamed anything.
        let ended = false;
        const endPhase = (answer?: object): void => {
            if (ended) {
                return;
            }
            ended = true;
            queue.push(new PhaseEnd(answer === undefined ? undefined : endOf(answer)));
        };

        let sendError: unknown;
        // Not awaited: frames arrive via onDelta while this resolves; awaiting first would buffer the turn's opening.
        const started: Promise<CursorRunHandle | undefined> = agent.send(prompt, options).catch((error: unknown) => {
            sendError = error;
            endPhase(error instanceof Error ? error : undefined);
            return undefined;
        });

        // Covers both silences the SDK can hold a turn in: a `send` that never resolves, and a run that resolves and
        // then never deltas. Cancel is best-effort, so the phase ends on this timer rather than on the cancel.
        let stalled = false;
        const stall = setTimeout(() => {
            if (sawDelta) {
                return;
            }
            stalled = true;
            void cancelRun(started, deps.logger);
            endPhase();
        }, FIRST_DELTA_MS);
        stall.unref();

        // Stop cancels the run instead of abandoning it, so Cursor unwinds tool calls and the transcript ends resolved.
        const onAbort = (): void => {
            void cancelRun(started, deps.logger);
            setTimeout(endPhase, CANCEL_GRACE_MS).unref();
        };
        // A pre-pull Stop hits an aborted signal no listener catches; unwatched, send starts a run nothing can cancel.
        const unwatchAbort = whenAborted(request.signal, onAbort);

        // Ends the phase when the run itself finishes, ending the drain below.
        let settled = false;

        // Not awaited: it lives as long as this phase's channel, and the frames below are what the turn is waiting on.
        const handedBack = channel === undefined ? Promise.resolve([]) : steerInto(started, channel, () => settled, deps.logger, held?.takeover?.past.again?.length ?? 0);

        const finished = (async () => {
            const handle = await started;
            if (handle === undefined) {
                return undefined;
            }
            const result = await handle.wait().catch((error: unknown) => {
                sendError = error;
                return undefined;
            });
            settled = true;
            endPhase(result ?? (sendError instanceof Error ? sendError : undefined));
            return result;
        })();

        let errored = false;
        try {
            for await (const item of held === undefined ? queue : followed(held, queue)) {
                if (item instanceof PhaseEnd) {
                    break;
                }
                for (const frame of item instanceof HeardDelta ? shown(item.update) : [item]) {
                    if (frame.kind === "error") {
                        errored = true;
                    }
                    yield frame;
                }
            }
            // What the restorer still holds goes out before anything that ends the phase.
            for (const frame of restorer?.flush() ?? []) {
                yield frame;
            }
            // Only the run's own settle resolves `finished`; a stall or a cancel grace ends the drain without one, and
            // awaiting it there is the hang this phase is bounded against.
            const result = settled ? await finished : undefined;
            refusedReplacement(replacing, sawDelta, sendError, result);
            if (stalled) {
                errored = true;
                yield { kind: "error", message: CURSOR_STALLED, code: "provider-outage", own: true };
            } else if (sendError !== undefined) {
                errored = true;
                yield await codedError(sendError, await cursorSdk());
            } else if (result?.status === "error") {
                errored = true;
                yield cursorRunErrorFrame(result.error);
            }
            yield* mapper.ending(settled && !errored);
        } finally {
            clearTimeout(stall);
            // One listener per phase; a plan turn runs two, so an unremoved one leaks into the next phase.
            unwatchAbort();
        }
        const captured = mapper.capture();
        const planText = captured.planText === undefined || shield === undefined ? captured.planText : shield.restore(captured.planText);
        return { errored: errored || captured.errored === true, planText, handedBack };
    }

    // One run of the turn: with `replacing`, Cursor's base is replaced by the owner's prompt, else everything is folded
    // onto it. `resume` is the agent to open; `relay` the turn's one consumer of its steering queue, shared by a retry.
    async function* attempt(
        request: AgentRequest<CursorCredential>,
        sdk: NonNullable<Awaited<ReturnType<typeof cursorSdk>>>,
        replacing: boolean,
        resume: string | undefined,
        relay: ReturnType<typeof steeringRelay> | undefined,
        extras: CursorTurnExtras,
    ): AsyncGenerator<AgentEvent> {
        const outlives = await outliving(request, deps);
        if (outlives === "given-up") {
            return;
        }
        const held = outlives?.held;
        // The SDK requires an explicit model with no default; the catalog is never empty, so this always resolves.
        const modelId = request.spec.model !== undefined && request.spec.model !== "" ? request.spec.model : (await deps.catalog.models()).default;
        const item = await deps.catalog.item(modelId);
        // Without the vendor record (persisted/seeded) the bare id is sent: an untranslatable effort isn't guessed.
        const selection: ModelSelection = item === undefined ? { id: modelId } : selectionFor(item, request.spec.effort);

        // Attachments ride the prompt as a file list; Cursor's read tool takes them off disk, like the OpenCode/Pi
        // runtimes. A sealed request's system prompt rides in front of its words (turnWords): the SDK's own seam for it is
        // entitlement-gated, and the hook service a turn's instructions go through is a setting source a sealed request
        // does not load.
        const { images, others } = splitAttachments(request.spec.attachments ?? []);
        const anchor = request.spec.isolation?.anchor;
        const { commands, words, told } = await turnWords(request, replacing);

        // The turn's tool list (cursor-tool-list.ts), held only where the hooks that check it are in place; a sealed
        // request already offers no tool at all.
        const list = request.policy.sealed === true ? undefined : request.policy.allowedTools;
        if (list !== undefined && !(await deps.hooks.covers(LIST_HOOKS))) {
            yield { kind: "error", message: CURSOR_LIST_HOOKS_MISSING, own: true };
            yield { kind: "done" };
            return;
        }

        // The privacy shield, reading this turn channel by channel (cursor-shield.ts). A sealed request was read whole
        // by the shield before it got here (privacy-shield.ts `seal`), so only a turn carries one.
        const shield = request.policy.sealed === true ? undefined : request.hooks.privacy;
        let shielded: ShieldedOpening | undefined;
        if (shield !== undefined) {
            // The hooks are how the shield reads this runtime at all: without them it would read nothing past the prompt.
            const refusal = (await deps.hooks.covers())
                ? await shieldedStart(shield, request, told)
                : { refused: { kind: "error" as const, code: "privacy-unshielded" as const, message: CURSOR_HOOKS_MISSING, own: true } };
            if ("refused" in refusal) {
                yield refusal.refused;
                yield { kind: "done" };
                return;
            }
            shielded = refusal;
        }
        const basePrompt = withFileNote(words, [...images, ...others]);
        const systemAppend = shield === undefined ? told.append : shielded?.append;
        const systemPrompt = shield === undefined ? told.replace : shielded?.replace;

        // One stream for the turn, two producers: the SDK's mapped deltas, and the custom tool handlers and hooks that
        // run inside Cursor's loop with no generator to yield from. They share it because a handler that parks on a
        // person is itself what stops the deltas, so a card waiting for the next one would never be shown — and the
        // handler holding the turn would never be answered.
        const queue = new EventQueue<PhaseItem>();
        const push = (event: AgentEvent): void => {
            held?.aside(event);
            queue.push(event);
        };

        // Ends with the attempt, so a card a hook or a tool still holds open is settled once the run is gone.
        const ended = new AbortController();
        // Whether the phase now running puts calls to a person (cursor-approvals.ts): a plan's read-only first phase
        // does not. Set by each send below.
        const phase = { asking: true };
        const owner = cursorOwner(request, push, AbortSignal.any([request.signal, ended.signal]), () => phase.asking);
        // Rulebook axis "hooks" makes a hold park on a card, not refuse, while the hook process waits on the socket.
        // Attached to the relay ahead of the options, because a script the model runs is consulted from inside its tool's
        // own handler, where no hook can reach it.
        const { gate, release } = vendorTurnGate(request, { push, ...opt("approve", owner?.approve), ...opt("written", held === undefined ? undefined : () => held.written()) });

        // While the shield reads the turn the daemon's own tools mask what they answer and every MCP server is reached
        // through the masking proxy; while it masks, the tools that read past it are withheld too. Watching changes
        // nothing Cursor can do: it only reads what passes. A tool list mounts only what it names.
        const customTools = await turnCustomTools(request.tools, owner, list);
        const mcpServers = listedMcpServers(cursorMcpServers(request), list);
        // The worn role's own skills, laid out where Cursor's loader reads them (cursor-skills.ts).
        const kit =
            request.policy.sealed === true
                ? { dirs: [], release: async () => {} }
                : held?.takeover === undefined
                  ? await projectKit(extras.skills ?? NO_SKILLS, request.spec.isolation)
                  : takenKit(kitNoted(held));
        const options = await turnOptions({ request, selection, systemPrompt, shield, shielded, list, customTools, mcpServers, dirs: kit.dirs, logger: deps.logger });

        // An anchored turn's agent runs in a runtime process born in its namespace, so the shell the SDK spawns and the
        // files it edits resolve /work to the worktree, as every other isolated runtime's do. The anchor's cwd is already
        // this request's cwd (stream-agent.ts), so the local store scopes the session the same way in either process.
        const namespace = anchor === undefined ? undefined : { pid: anchor.pid, cwd: anchor.cwd, ...opt("namespace", anchor.namespace) };
        const ofItsOwn = async () => ({
            sdk,
            sdkEntry: await cursorSdkEntry(),
            spawnDepth: request.spec.spawnDepth ?? 0,
            logger: deps.logger,
            ...opt("owner", request.spec.conversationId),
        });
        const underDaemon = async (): Promise<CursorHost> => (namespace === undefined ? inProcessHost(sdk) : namespacedHost({ namespace, ...(await ofItsOwn()), ...deps.runtime }));
        const host =
            outlives === undefined
                ? await underDaemon()
                : heldHost(
                      { held: outlives.held, hookKey: outlives.hooks.key, namespace, cwd: request.spec.cwd, ...(await ofItsOwn()), ...opt("command", deps.runtime?.command) },
                      underDaemon,
                  );
        if (outlives !== undefined && outlives.held.takeover === undefined) {
            // Written as the agent starts, before it is told a word.
            void noteTurn(outlives.held, outlives.hooks.key, kit.dirs);
        }

        let agent: CursorSession | undefined;
        try {
            const opened = await host(resume, options);
            // While the shield reads the turn, everything sent to the agent goes through it: the prompt, a plan's
            // revision, the approval, steering and follow-ups alike.
            agent = shield === undefined ? opened : shieldedSession(opened, shield);
        } catch (error) {
            release();
            await kit.release();
            yield await codedError(error, sdk);
            yield { kind: "done" };
            return;
        }

        // Session id a follow-up resumes on, and the id the hook gate correlates a consult back to.
        yield { kind: "session", sessionId: agent.agentId };
        yield { kind: "init", model: modelId };
        if (commands.length > 0) {
            yield { kind: "commands", items: commands.map(({ name, description }) => ({ name, description })) };
        }

        // The session's shell gets the turn's credentials and the heavy table's environment, so its programs queue
        // and its installs take the install lane as a Claude Code turn's do.
        const shellEnv = { ...request.tools.cliEnv, ...(await vendorShellEnv(request.tools, { ...process.env, ...request.tools.cliEnv })) };
        const retire = deps.hooks.register(
            hookTurn({ agentId: agent.agentId, request, shellEnv, systemAppend, gate, push, shield, list, owner, skills: extras.skills, held: outlives?.hooks }),
        );

        // The SDK's local store marks a run finished only from inside the process that ran it, so a daemon killed
        // mid-run (an OOM kill, a restart) leaves that run RUNNING on disk, and every later send on the agent throws
        // "already has active run" for good. Turns on one conversation are serialized, so any run still open when a
        // resumed agent's first send goes out is that orphan: `force` expires it, the SDK's own recovery for exactly
        // this. Later phases of the same turn follow a run this process settled itself, and are sent plainly.
        let orphanPossible = resume !== undefined;

        try {
            const live = agent;
            const send = async function* (prompt: string, planning: boolean): AsyncGenerator<AgentEvent, { errored: boolean; planText?: string }> {
                // Each phase borrows its own channel and closes it, so a message typed during a plan's approval pause
                // waits for the executing phase instead of being delivered to the run that already finished.
                const channel = relay?.();
                phase.asking = !planning;
                const force = orphanPossible;
                orphanPossible = false;
                try {
                    const outcome = yield* runPhase(live, request, queue, prompt, selection, planning, channel, force, shield, replacing, held);
                    // The run has settled, so this phase takes no more steering. Planning leaves what is still queued
                    // for the executing phase; the last phase closes the turn's queue, so a message sent after this is
                    // refused at the route rather than left in a relay nothing will read again.
                    if (planning) {
                        channel?.close();
                    } else {
                        request.spec.steering?.close();
                    }
                    const handedBack = await outcome.handedBack;
                    if (handedBack.length === 0 || outcome.errored || request.signal.aborted) {
                        if (handedBack.length > 0) {
                            deps.logger.warn(
                                { messages: handedBack.length },
                                "cursor: steering messages not taken by a run that failed or was stopped",
                            );
                        }
                        return { errored: outcome.errored, ...opt("planText", outcome.planText) };
                    }
                    // Sent on the same agent and in the same mode, so a plan still ends in a plan; it has no steering of
                    // its own, since admission already closed. The session masks it like any other message.
                    const followUp = yield* runPhase(live, request, queue, handedBack.join("\n\n"), selection, planning, undefined, false, shield, replacing, held);
                    return { errored: followUp.errored, ...opt("planText", followUp.planText ?? outcome.planText) };
                } finally {
                    channel?.close();
                }
            };

            yield* planMode(
                PLAN_EMULATED,
                request,
                () => ({
                    // The preamble rides the prompt though mode:"plan" enforces read-only: it tells the model to end with a
                    // plan.
                    prompt: `${PLAN_PREAMBLE}${basePrompt}`,
                    async *plan(prompt) {
                        const outcome = yield* send(prompt, true);
                        // One session across phases (and the checks' follow-up): undefined keeps the emulation's seed.
                        return { sessionId: undefined, planText: outcome.planText, errored: outcome.errored };
                    },
                    execute: (_sessionId, prompt) => send(prompt, false),
                }),
                () => send(basePrompt, false),
                { followUp: (note) => send(note, false), editChecks: CURSOR.editChecks },
            );
        } catch (error) {
            if (error instanceof SystemPromptRefused) {
                error.agentId = agent.agentId;
            }
            throw error;
        } finally {
            // Order matters: retire, then release, then close; a consult between finds no turn, and is allowed. The
            // release also settles a card a hook or tool left open when the run ended without waiting for it.
            retire();
            release();
            ended.abort();
            agent.close();
            await kit.release();
        }
        yield { kind: "done" };
    }

    // The accounts that may not replace Cursor's base prompt, each learned from its first turn that tried: the entitlement
    // is the account's, server-side, and nothing answers it ahead of a send. Kept for the daemon's life, by hashed key.
    const appendOnly = new Set<string>();

    const cursorAgent = async function* (request: AgentRequest<CursorCredential>, extras: CursorTurnExtras): AsyncGenerator<AgentEvent> {
        const sdk = await cursorSdk();
        if (sdk === undefined) {
            yield { kind: "error", message: CURSOR_SDK_MISSING, own: true };
            yield { kind: "done" };
            return;
        }
        const apiKey = request.credential.apiKey;
        if (apiKey === "") {
            // Reached only when a request is built by hand; planCursorTurn already refuses first with the same code.
            yield { kind: "error", message: "Connect your Cursor subscription in Sandbox ▸ Agent to run Cursor.", code: "subscription-required", own: true };
            yield { kind: "done" };
            return;
        }
        // This turn's one consumer of the steering queue; absent for a bench or benchmark run with no queue.
        const relay = request.spec.steering === undefined ? undefined : steeringRelay(request.spec.steering);
        const account = accountOf(apiKey);
        const replacing = request.policy.sealed !== true && nonBlank(request.spec.systemPrompt) !== undefined && !appendOnly.has(account);
        try {
            yield* attempt(request, sdk, replacing, request.spec.sessionId, relay, extras);
        } catch (error) {
            if (!(error instanceof SystemPromptRefused)) {
                throw error;
            }
            // Refused before Cursor said a word: the turn runs again on the append path, on the agent the refusal opened.
            appendOnly.add(account);
            // An agent an earlier daemon started is that refused one, and the turn has no other to go on with: it runs again from
            // its start (agent/run/held/held-attach.ts).
            if (request.spec.held?.takeover !== undefined) {
                request.spec.held.giveUp();
                return;
            }
            deps.logger.info({ reason: error.message }, "cursor: this account may not replace Cursor's base prompt; its turns append to it instead");
            yield* attempt(request, sdk, false, error.agentId ?? request.spec.sessionId, relay, extras);
        }
    };
    return (request: AgentRequest<CursorCredential>, extras: CursorTurnExtras = {}): AsyncGenerator<AgentEvent> => {
        const frames = cursorAgent(request, extras);
        return heldProcessOf(request.spec)?.pulled(frames, request.signal) ?? frames;
    };
};
