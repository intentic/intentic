import type { ContentBlock, CreateTerminalRequest, PromptResponse, RequestPermissionRequest, SessionNotification } from "@agentclientprotocol/sdk/unstable";
import { acpSdk } from "./acp-sdk.js";
import { ACP, type AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { agentSessionName } from "@intentic/sandbox-contract/session-names";
import type { AgentRequest, ContainerCredential } from "../../agent/providers/agent-request.js";
import { Reached } from "../../agent/run/held/held-position.js";
import { heldProcessOf } from "../../agent/run/held/held-run.js";
import type { CommandGuard } from "../../guard/command-guard.js";
import type { TurnTaint } from "../../guard/turn-taint.js";
import { type Person, personOfTurn } from "../../agent/person/person.js";
import { imageBlock } from "../../agent/prompt/attachment-images.js";
import { runtimeKilled } from "../../agent/subagents/child-death.js";
import { withStderrTail } from "../../engines/failure-sentences.js";
import { commandFirstTexts } from "../../agent/run/command-turn.js";
import type { PlanPhaseResult } from "../decorators/plan-mode.js";
import {
    DEFAULT_TURN_TIMEOUTS,
    EXPIRED,
    idleWait,
    type IdleWait,
    SETTLED,
    type TurnWatchdog,
    turnWatchdog,
    withTurnCap,
    expiredFrame,
} from "../decorators/turn-watchdog.js";
import { answerVendorAsk } from "../decorators/vendor-ask.js";
import { whenAborted } from "@intentic/base/async";
import { textPlanTurn, vendorTurn } from "../decorators/vendor-turn.js";
import { type AcpConnection, type AcpConnections, AgentStoppedStarting, releasingSession, type TurnHooks } from "./acp-connection.js";
import type { HeldTurn } from "./acp-held-connection.js";
import type { AcpLaunch, AcpSessionMeta } from "./acp-spawn.js";
import { answerElicitation, answerVendorQuestion } from "./acp-elicitation.js";
import { type ChildSession, childFrame } from "@intentic/acp-events/dialects";
import { sessionUpdateEvent } from "./acp-events.js";
import { allowedBy, refusePermission } from "@intentic/acp-events/answers";
import { admittedPrograms, callAskOf, decidePermission, type PermissionPhase, permissionCommand } from "./acp-permissions.js";
import { acpTerminalShell, terminalProgram } from "./acp-terminal.js";
import { type AcpTimeouts, cancelOnStop, openToolCalls, phasePull, sealedWords } from "./acp-prompt.js";
import { type ErrorFrame, failureFrame, failureOn, openPhaseSession } from "./acp-session-setup.js";
import { tmuxRunEnabled } from "../../agent/tools/agent-terminals.js";
import { opt } from "../../opt.js";

// The ACP provider adapter, the seam runAgent/createCodexAgent/createOpenCodeAgent share: AgentRequest in, AgentEvent out,
// over any agent speaking the Agent Client Protocol. One warm connection per agent, one session per conversation. A
// documented floor, not the native ceiling: MCP tools pass through only when advertised, and a turn names a model through
// AcpTurnOptions only where someone picked one (a native provider's catalog, a spawn naming one). What the agent advertises
// per session is used where it is: its modes for the turn's posture (acp-events modes.ts), its `thought_level` option for the
// turn's effort, and form elicitation for questions (acp-elicitation.ts).
//
// A turn whose agent outlives the daemon (acp-held.ts) runs the same way on a process of its own. What it draws of each of
// the agent's messages goes through its queue with where the message ends, which is how a later daemon knows what was drawn.

// What a provider built on this runtime decides per turn beyond the request: Devin's and the vendor CLIs' arms from their
// catalogs, an installed agent's from the model its turn names (acp-adapter.ts).
export interface AcpTurnOptions {
    // A value the session's model option offers (acp-events model.ts): the session is switched to it before the prompt and the
    // turn announces it. Absent, the agent keeps its own pick and nothing is announced.
    readonly model?: string | undefined;
    // The program is one the owner added, not one the sandbox installs: its exiting as it starts is theirs to repair.
    readonly ownersProgram?: true;
}

// A program of the owner's that ended by itself as it started, in the sandbox's words with its output behind them. One
// killed stays uncoded, since a kill for memory is known by those words (child-death.ts).
const ownersProgramStopped = (error: unknown): ErrorFrame | undefined =>
    error instanceof AgentStoppedStarting && !runtimeKilled(error.how)
        ? {
              kind: "error",
              code: "agent-program-stopped",
              own: true,
              message: withStderrTail(`This agent's own program ${error.how} as it started, before it could take the message.`, error.stderr),
          }
        : undefined;

// The plan card is the daemon's on every ACP agent, whatever modes it advertises: the protocol has no signal that a plan
// is ready for a yes, so the emulation (plan-mode.ts) runs the two phases, with the agent's own plan mode under the first
// where it has one (acp-events modes.ts).
const EMULATED_PLAN: Pick<AgentCapabilities, "permissions" | "editChecks"> = { permissions: "plan", editChecks: ACP.editChecks };

// What one phase reads of its turn: its phase, the turn's rulebook gate (one for the whole turn, its sink repointed per
// phase rather than rebuilt), and the person its cards ask.
interface PhaseTurn {
    readonly phase: PermissionPhase;
    readonly captureText: boolean;
    // A sealed request (agent-request.ts `policy.sealed`): every call the agent asks about is refused, no form or
    // terminal is offered, and nobody is asked, since the prompt is everything the model reads.
    readonly sealed: boolean;
    readonly gate: CommandGuard;
    // The gate's taint bit, which a daemon tool's outside result marks (turn-relay.ts).
    readonly taint: TurnTaint;
    readonly sink: { push: (event: AgentEvent) => void };
    // Who answers the turn's cards, one person for every phase of it; a card an agent left open is settled as it ends.
    readonly person: Person;
    // Aborted when the turn is stopped or given up on: ends every command the daemon still runs for it, whichever phase
    // started it, since an agent that answers a cancel need not have killed them.
    readonly commands: AbortController;
}

// What waits for the turn: a frame, or, of an agent that outlives the daemon, the end of one of its messages, behind all
// that message drew.
type Queued = AgentEvent | Reached;

// How a phase reads what the agent says: its updates into the queue (a child session's under the call that spawned it,
// a planning phase's answer held back as the plan), and what its dialect read beyond the protocol.
const phaseReading = (
    connection: AcpConnection,
    request: AgentRequest,
    captureText: boolean,
    into: { readonly said: (...events: readonly AgentEvent[]) => void; readonly held: { text: string }; readonly wake: () => void },
): Pick<TurnHooks, "onUpdate"> & Required<Pick<TurnHooks, "onFrames">> => ({
    onUpdate: (notification: SessionNotification, child?: ChildSession): void => {
        const update = notification.update;
        if (child === undefined && captureText && update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
            // Plan phase: the agent's answer is the plan, held back rather than streamed as deltas.
            into.held.text += update.content.text;
            into.wake();
            return;
        }
        const read = sessionUpdateEvent(update, request.spec.cwd, connection.terminalExit, connection.dialect);
        const event = read === undefined || child === undefined ? read : childFrame(read, child, notification.sessionId);
        if (event !== undefined) {
            into.said(event);
        }
        into.wake();
    },
    // Called with no frames too, so a turn held open on the agent's own wake-up looks again.
    onFrames: (events) => {
        into.said(...events);
        into.wake();
    },
});

// The phase's queue on a process that outlives the daemon: which message each frame is of, and the marks between them.
const queueOf = ({ outlives }: AcpConnection, wake: () => void) => {
    const queue: Queued[] = [];
    const ends = new WeakMap<AgentEvent, number>();
    let over = false;
    const unheard = outlives?.position.heardBy((at) => {
        queue.push(new Reached(at));
        wake();
    });
    return {
        queue,
        ends,
        // Frames of the message the agent's client is on.
        said: (...events: readonly AgentEvent[]): void => {
            const at = outlives?.position.on;
            for (const event of events) {
                if (at !== undefined) {
                    ends.set(event, at);
                }
                queue.push(event);
            }
        },
        // A frame from beside what the agent says: a card, the terminal's tab.
        beside: (event: AgentEvent): void => {
            // Nobody takes one off a queue whose phase is over, which the run would wait for.
            if (!over) {
                outlives?.held.aside(event);
                queue.push(event);
            }
        },
        close: (): void => {
            over = true;
            unheard?.();
        },
    };
};

// The phase's pull over that queue. Of an agent that outlives the daemon the run hears as the turn is done with each of its
// messages (agent/run/held/held-position.ts): with all of what one drew, so a frame is only ever part of it.
const turnPull = <T extends symbol>(
    { outlives }: AcpConnection,
    ends: WeakMap<AgentEvent, number>,
    pull: () => Promise<Queued | T>,
): (() => Promise<AgentEvent | T>) => {
    const items =
        outlives === undefined
            ? undefined
            : outlives.held.follow({ next: async () => ({ done: false, value: await pull() }) }, (next) => {
                  if (next instanceof Reached) {
                      return { at: next.at };
                  }
                  // Settled, the turn is on the answer to its prompt, which draws what it used and how it ended.
                  return typeof next === "symbol" ? { at: outlives.position.reached } : { at: ends.get(next), satOn: true };
              });
    return async () => {
        for (;;) {
            const next = items === undefined ? await pull() : (await items.next()).value;
            if (!(next instanceof Reached)) {
                return next;
            }
        }
    };
};

// A phase's live half: what the agent sends lands in `queue` (or, while planning, in `text`), and every landing wakes
// the loop. The gate's sink is repointed here, since the gate outlives a phase and the queue does not. `clock` is the
// phase's watchdog, held while a permission, a form or a command is decided: the agent is waiting on the daemon then,
// and a card open on a person is not a stalled agent.
const bindPhase = (connection: AcpConnection, request: AgentRequest, session: string, turn: PhaseTurn, wait: IdleWait, clock: Pick<TurnWatchdog, "hold">) => {
    const { queue, ends, said, beside, close } = queueOf(connection, wait.wake);
    const held = { text: "" };
    turn.sink.push = (event) => {
        beside(event);
        wait.wake();
    };
    const push = (event: AgentEvent): void => turn.sink.push(event);
    const { person } = turn;
    // Either card holds the watchdog while it is open. `permission` below holds it for the whole decision.
    const via = { push, hold: clock.hold };
    // A turn in `default` mode puts every call the agent asks about to a person; planning never does, its mutating calls
    // already refused.
    const approve =
        turn.phase === "execute" && request.policy.permissionMode === "default"
            ? (ask: RequestPermissionRequest) => person.approve(callAskOf(ask, { cwd: request.spec.cwd, enforcing: turn.gate.enforcing }), { push })
            : undefined;
    const admitted = admittedPrograms(request.spec.cwd);
    connection.outlives?.past?.admit(admitted);
    const { onUpdate, onFrames } = phaseReading(connection, request, turn.captureText, { said, held, wake: wait.wake });
    // terminal/create runs in the conversation's own tmux session; the first one surfaces it in the panel.
    const tmuxSession = agentSessionName(session);
    const shell = acpTerminalShell(request, session, tmuxRunEnabled(), turn.commands.signal);
    let terminalSurfaced = false;
    if (turn.sealed) {
        // No form (absent declines it) and no terminal (absent refuses it); a permission is refused without asking.
        return { queue, ends, held, unbind: connection.bindTurn(session, { onUpdate, onFrames, permission: async (permissionRequest) => refusePermission(permissionRequest) }) };
    }
    const unbind = connection.bindTurn(session, {
        onUpdate,
        onFrames,
        permission: async (permissionRequest) => {
            const release = clock.hold();
            try {
                const answer = await decidePermission(permissionRequest, turn.phase, request.signal.aborted, turn.gate, push, approve);
                const command = permissionCommand(permissionRequest);
                if (command !== undefined && allowedBy(permissionRequest, answer)) {
                    admitted.add(command.program, command.folder);
                }
                return answer;
            } finally {
                release();
            }
        },
        // A form the agent asks for (ACP elicitation), and a question it asks through a request of its own (Grok's
        // ask-user tool).
        elicit: (form) => answerElicitation(form, person, via),
        ask: (question) => answerVendorQuestion(question, person, via),
        ...(tmuxSession !== undefined
            ? {
                  terminal: {
                      session: tmuxSession,
                      cwd: request.spec.cwd,
                      ended: turn.commands.signal,
                      onCreate: () => {
                          if (!terminalSurfaced) {
                              terminalSurfaced = true;
                              push({ kind: "terminal", session: tmuxSession });
                          }
                      },
                      // The daemon runs this command itself, so the rulebook is asked here, unless the permission the
                      // agent asked about this very command already answered it.
                      admit: async (create: CreateTerminalRequest) => {
                          const program = terminalProgram(create);
                          const answer = admitted.take(program, create.cwd)
                              ? { allow: true as const }
                              : await answerVendorAsk(
                                    { gate: turn.gate, push, hold: clock.hold },
                                    { tool: "terminal", program, cwd: create.cwd ?? undefined, canRefuse: true },
                                );
                          if (!answer.allow) {
                              throw new Error(answer.reason);
                          }
                          // Then run as every judged shell runs a line (acp-terminal.ts acpTerminalShell).
                          const prepared = await shell.prepare(create);
                          // Stopped while it was decided or prepared: it never starts.
                          turn.commands.signal.throwIfAborted();
                          return prepared;
                      },
                  },
              }
            : {}),
    });
    const release = (): void => {
        unbind();
        close();
        void shell.dispose();
    };
    return { queue, ends, held, unbind: release };
};

// What the prompt's own answer says once it settles: a thrown failure, or a stop reason the agent gave up on. End_turn
// or a cancel is a normal finish; a cancel surfaces nothing extra, the user stopped it.
const settledFailure = async (response: PromptResponse | undefined, failure: unknown, connection: AcpConnection): Promise<string | undefined> => {
    if (failure !== undefined) {
        return failureOn(failure, connection);
    }
    const stopReason = response?.stopReason;
    if (stopReason === "refusal") {
        return "The agent refused this request.";
    }
    return stopReason === "max_tokens" || stopReason === "max_turn_requests" ? `The agent stopped early (${stopReason}).` : undefined;
};

// The prompt's words as text blocks: one, or a command's words first and the daemon's notes after (command-turn.ts).
const textBlocks = (text: string, command: string | undefined): ContentBlock[] => commandFirstTexts(text, command).map((part) => ({ type: "text", text: part }));

// One prompt turn on one session: resolves/creates/loads it, binds routing, and streams mapped updates until the
// response settles or the watchdog fires. Never emits the terminal `done`; callers do once the whole turn settles.
async function* runAcpTurn(
    connection: AcpConnection,
    request: AgentRequest,
    prompt: ContentBlock[],
    sessionId: string | undefined,
    turn: PhaseTurn & {
        readonly timeouts: AcpTimeouts;
        // The turn's model, settled before every phase's prompt and announced once (`announced` outlives the phase).
        readonly model: { readonly wanted: string | undefined; announced: boolean };
        // The launch's per-session `_meta` (AcpLaunch.sessionMeta).
        readonly sessionMeta: AcpSessionMeta | undefined;
    },
): AsyncGenerator<AgentEvent, PlanPhaseResult> {
    const { session, running, failed: unopened } = yield* openPhaseSession(connection, request, sessionId, turn);
    if (unopened) {
        return { sessionId: session ?? sessionId, planText: "", errored: true };
    }
    if (session === undefined) {
        return { sessionId: undefined, planText: "", errored: true };
    }
    if (running !== undefined && !turn.model.announced) {
        turn.model.announced = true;
        yield { kind: "init", model: running };
    }
    const wait = idleWait();
    // Started before the phase binds, since a permission the agent asks for holds it.
    const clock = turnWatchdog(turn.timeouts);
    const { queue, ends, held, unbind } = bindPhase(connection, request, session, turn, wait, clock);
    // The daemon's own tools (daemon-servers.ts) reach this phase: a card they raise lands in its stream, a call they
    // answer holds its watchdog, and a script the agent runs through `code` is asked of the turn's gate. Per phase, as the
    // queue and clock are; what a tool did between phases waits in the relay.
    const detach = request.hooks.relay?.attach({
        push: turn.sink.push,
        hold: clock.hold,
        guard: { gate: turn.gate, taint: turn.taint },
        ...opt("written", connection.outlives === undefined ? undefined : () => connection.outlives!.held.written()),
    });
    const { cancel, unwatch: unwatchAbort } = cancelOnStop(connection, session, request.signal, wait);
    const calls = openToolCalls(clock);
    let settled = false;
    let response: PromptResponse | undefined;
    let failure: unknown;
    const promptPromise = connection.agent
        .request(acpSdk().methods.agent.session.prompt, { sessionId: session, prompt })
        .then((result) => {
            response = result;
        })
        .catch((error: unknown) => {
            failure = error;
        })
        .finally(() => {
            settled = true;
            calls.settled();
            wait.wake();
        });
    // Settled once the prompt has answered and the agent owes the session no wake-up of its own (a background subagent
    // still running, or one that said it will report back): what the wake says lands on this turn, not on no turn. The
    // watchdog still bounds the wait; a stop's grace still ends it.
    // What the turn used, said however it ends: the model calls of a prompt that failed or was stopped were paid for too.
    const used = (): AgentEvent[] => {
        const frame = connection.usage.taken(session, response);
        return frame === undefined ? [] : [frame];
    };
    const pull = turnPull(
        connection,
        ends,
        phasePull(queue, () => settled && !connection.reader.holding(session), { clock, wait, signal: request.signal, graceMs: turn.timeouts.abortGraceMs }),
    );
    try {
        for (let next = await pull(); next !== SETTLED; next = await pull()) {
            if (next === EXPIRED) {
                // Cancel is best-effort. The process may be serving other conversations' turns, so this one lets go of
                // its session and the connection ends the process only if none is left (acp-connection.ts); sessions
                // die with it, and the next send self-heals.
                cancel();
                turn.commands.abort();
                unbind();
                connection.abandon(session);
                yield* used();
                if (!request.signal.aborted) {
                    yield expiredFrame(clock, (why) => `ACP agent timed out: ${why}. It was stopped; send again to retry.`);
                }
                return { sessionId: session, planText: held.text, errored: true };
            }
            calls.see(next);
            yield next;
        }
        await promptPromise;
        yield* used();
        const failed = await settledFailure(response, failure, connection);
        if (failed !== undefined) {
            yield failureFrame(failed, failure);
        }
        return { sessionId: session, planText: held.text, errored: failed !== undefined };
    } finally {
        detach?.();
        unbind();
        unwatchAbort();
    }
}

// The agent of a turn that is held (agent/run/held); a helper's one question is nobody's to go on with.
const heldTurnOf = ({ spec, policy }: AgentRequest): HeldTurn | undefined => {
    const held = policy.sealed === true ? undefined : heldProcessOf(spec);
    return held === undefined ? undefined : { held, sessionId: spec.sessionId, conversationId: spec.conversationId, spawnDepth: spec.spawnDepth ?? 0 };
};

// One pooled process per id: an installed card's own id, or a native provider's per-account key, since the launch's
// environment is the process's whole identity. A connection failure surfaces as an error frame, then done.
export const createAcpAgent = (connections: AcpConnections, timeouts: AcpTimeouts = DEFAULT_TURN_TIMEOUTS) => {
    async function* runAcpAgent(
        id: string,
        launch: AcpLaunch,
        request: AgentRequest<ContainerCredential>,
        options: AcpTurnOptions,
        turn: HeldTurn | undefined,
    ): AsyncGenerator<AgentEvent> {
        const model = { wanted: options.model, announced: false };
        yield* vendorTurn(request, {
            open: () => connections.acquire(id, launch, request.spec.cwd, turn),
            // The turn's use of the process ends with it: one that opened no conversation's session (a helper's) goes
            // after the short grace rather than the idle reap (acp-connection.ts).
            close: (connection) => connection.letGo(),
            unopened: "ACP agent failed to start",
            ...(options.ownersProgram === true ? { unopenedFrame: ownersProgramStopped } : {}),
            // A session/new failure or a connection torn down mid-turn, with the agent's own stderr folded in.
            failure: failureOn,
            async *serve (connection, gate, taint) {
                // Starts as a no-op; each phase repoints it at its own queue, while the gate outlives the phase.
                const sink = { push: (_event: AgentEvent) => {} };
                // Ends with the turn, settling any form or approval card an agent that moved on left open.
                const ended = new AbortController();
                // Watched here rather than per phase, so a stop at the plan card ends what planning left running. Let go
                // of with the turn: one that ended by itself leaves its commands to the agent.
                const commands = new AbortController();
                const unwatchStop = whenAborted(request.signal, () => commands.abort());
                const phase = {
                    timeouts: withTurnCap(timeouts, request.spec),
                    gate,
                    taint,
                    sink,
                    person: personOfTurn(request, { signal: AbortSignal.any([request.signal, ended.signal]), keepsAlways: !gate.enforcing }),
                    commands,
                    model,
                    sessionMeta: launch.sessionMeta,
                };
                try {
                    if (request.policy.sealed === true) {
                        // A helper's one question on a fresh session with nothing mounted (mcpServersOf reads an empty
                        // list), in the agent's read-only plan mode where it has one, its answer streamed rather than
                        // held. ACP has no system prompt channel, so it rides in front of the words, as Cursor's does.
                        // Nobody resumes a helper's session, so it ends with its answer, or with the helper stopped.
                        yield* releasingSession(
                            connection,
                            runAcpTurn(connection, request, [{ type: "text", text: sealedWords(request) }], undefined, {
                                ...phase,
                                phase: "plan",
                                captureText: false,
                                sealed: true,
                            }),
                        );
                        return;
                    }
                    // Native image blocks when the agent advertises image prompts; everything else rides the file note.
                    yield* textPlanTurn(EMULATED_PLAN, request, connection.capabilities.promptCapabilities?.image === true, (text, images, sessionId, planning) =>
                        runAcpTurn(connection, request, [...textBlocks(text, request.spec.command), ...images.map(imageBlock)], sessionId, {
                            ...phase,
                            phase: planning ? "plan" : "execute",
                            captureText: planning,
                            sealed: false,
                        }),
                    );
                } finally {
                    unwatchStop();
                    ended.abort();
                }
            },
        });
    }
    return (id: string, launch: AcpLaunch, request: AgentRequest<ContainerCredential>, options: AcpTurnOptions = {}): AsyncGenerator<AgentEvent> => {
        const turn = heldTurnOf(request);
        const frames = runAcpAgent(id, launch, request, options, turn);
        return turn?.held.pulled(frames, request.signal) ?? frames;
    };
};
