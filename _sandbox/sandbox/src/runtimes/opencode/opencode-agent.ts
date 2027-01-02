import { OPENCODE } from "@intentic/sandbox-contract/models/agent-runtimes";
import { OPENCODE_GEMINI_PROVIDER } from "@intentic/sandbox-contract/models/provider-specs";
import { basename } from "node:path";
import type { OpenCodeClient, OpenCodeEvent, PermissionRule } from "@opencode/client";
import type { AgentCommand } from "@intentic/sandbox-contract/events/requests";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { displayNameOf } from "@intentic/agent-context/tool-calls";
import { whenAborted } from "@intentic/base/async";
import { isFetchNetworkFailure, networkCodeOf } from "@intentic/base/errors";
import type { AgentRequest, OpenCodeCredential } from "../../agent/providers/agent-request.js";
import { type SteeringChannel, steeringRelay } from "../../agent/checkpoints/agent-steering.js";
import { withFileNote } from "../../sessions/vocabulary/attachment-note.js";
import { loadAttachments } from "../../agent/prompt/attachment-images.js";
import { vendorShellEnv } from "../../agent/run/vendor-shell-env.js";
import { workloadStamp } from "../../seams/workload-stamp.js";
import { type EmulatedPlan, PLAN_PREAMBLE, planMode } from "../decorators/plan-mode.js";
import { DEFAULT_TURN_TIMEOUTS, EXPIRED, expiredFrame, type TurnLimits, turnLimitsOf, type TurnTimeouts, type TurnWatchdog, turnTimeoutsFor, turnWatchdog } from "../decorators/turn-watchdog.js";
import { modelUnavailableFrame } from "../../agent/run/frames/error-frames.js";
import type { CommandGuard } from "../../guard/command-guard.js";
import type { TurnTaint } from "../../guard/turn-taint.js";
import type { TurnRelay } from "../daemon-tools/turn-relay.js";
import { planPhaseOf, type TurnCapture, type TurnTokens, usageTotals } from "../decorators/vendor-events.js";
import { vendorTurnGate } from "../decorators/vendor-gate.js";
import { roleLimitsOf } from "../daemon-tools/policy-gate.js";
import { opt } from "../../opt.js";
import { isChatModel, OPENCODE_XAI_PROVIDER, parseModelSuggestions } from "./xai-models.js";
import { openCodeBackendLabel, type OpenCodeLease, type OpenCodeService } from "./opencode.js";
import { OPENCODE_AGENTS } from "./opencode-config.js";
import { sessionRulesOf } from "./allowlist/opencode-session-rules.js";
import { type ShellRoute, shellPaneOf, shellRouteOf } from "./shell/opencode-shell.js";
import { type CallAsk, EACH_CALL, type Person, personOfTurn } from "../../agent/person/person.js";
import { doorJobSeed, tmuxRunEnabled } from "../../agent/tools/agent-terminals.js";
import type { PermissionAsk, SessionJudge, SessionJudges } from "./opencode-permissions.js";
import { openCodeProse } from "./opencode-prose.js";
import { isToolEvent, sessionNotice, sessionOf, stepTokens, tokensOf, toolCards, type TurnView, unreportedTokens } from "./opencode-frames.js";
import { isAppForm } from "./opencode-forms.js";
import { errorDetail, executionErrorFrame, type FailureTarget, isModelInvalid } from "./opencode-failures.js";
import { mcpServersOf, mcpToolNameOf, openCodeMounts, type OpenCodeMounts } from "./opencode-mcp.js";
import { openCodeSubagents } from "./opencode-subagents.js";
import { commandIn, commandsAt } from "./opencode-commands.js";
import { handBack, leaveTurn, noticeVia } from "./shell/opencode-leftovers.js";
import type { CaughtUp, HeldMessage } from "./held/held-message.js";
import { type HeldSession, heldSessionOf } from "./held/held-session.js";
import type { SentMessage } from "./held/turn-file.js";
import {
    answerForm,
    appAsking,
    backgroundWaitOver,
    closeForms,
    type DaemonItem,
    FOLLOW_UP_MS,
    formSettled,
    type HandedOver,
    heardBefore,
    isDaemonItem,
    isExecutionEnd,
    noteCall,
    noteExecution,
    noteOutside,
    noteInbox,
    ownHandover,
    type RaisedFrame,
    raiseOn,
    readBack,
    sendSteer,
    SETTLED,
    settling,
    standingForms,
    type TurnProgress,
    turnProgress,
    turnQueue,
    type TurnQueue,
    type TurnReading,
} from "./opencode-turn.js";

// The OpenCode loop Grok and Gemini both run on: AgentRequest in, AgentEvent frames out, over one shared `opencode serve`.

// A picture as OpenCode's prompt takes it: a data URL, since the server is reached over HTTP and reads no path of ours.
interface PromptFile {
    readonly uri: string;
    readonly name?: string;
}

// One OpenCode turn: the runner creates or resumes its session and yields its events; injected so tests drive a fake stream.
export interface OpenCodeTurn {
    readonly prompt: string;
    readonly sessionId?: string;
    readonly cwd: string;
    readonly model?: string;
    // OpenCode's provider id to drive this turn on. Per-turn: one shared opencode serve carries every provider.
    readonly provider: string;
    // Which agent runs it: "plan" is read-only (proposes), "build" executes.
    readonly agent: "plan" | "build";
    // Whether `system` is the whole system text rather than an addition to OpenCode's own base prompt: the turn then runs
    // on the daemon's twin of its agent, whose base is blank (opencode-config.ts OPENCODE_AGENTS).
    readonly replacesBase?: true;
    // The reasoning tier the turn asked for, sent as the session's model variant where the model declares that tier.
    readonly effort?: string;
    // The whole environment the session's shell runs with (OpenCode's `session.environment` replaces it outright): the
    // daemon's own, the turn's cli-kind credentials, its heavy-command lane and the conversation's workload stamp.
    readonly env?: Readonly<Record<string, string>>;
    // Command-rulebook gate for this turn, registered against the session id once it exists.
    readonly gate: CommandGuard;
    // Who answers the turn's cards: a form a session raises (OpenCode's `question` tool), and with `approves` (a turn in
    // `default` mode) each edit, fetch or command the rulebook let through. Absent cancels every form.
    readonly person?: Person;
    readonly approves?: boolean;
    // The turn's tool list (TurnPolicy.allowedTools): its session offered only the listed tools (allowlist/opencode-allowlist.ts),
    // and every command its shell runs checked against the list's shell entries. A lean profile's turn has a list of its own.
    readonly allowedTools?: readonly string[];
    readonly harnessProfile?: NonNullable<AgentRequest["spec"]["harnessProfile"]>;
    readonly role?: SessionJudge["role"];
    // How a command its sessions' shell runs is routed (shell/opencode-shell.ts), for the session it is created on, a card for
    // the panel going to `push`: in the conversation's terminal pane, its secret references resolved, its output masked.
    readonly shell?: (sessionId: string, push: (frame: AgentEvent) => void) => ShellRoute;
    // A notice on the turn's own record, for the person: a background shell the turn stopped as it ended.
    readonly say?: (text: string) => void;
    // The daemon's own servers' late half (turn-relay.ts): attached once this message's queue and watchdog exist, so a
    // card a door tool raises lands in the turn's stream, a call it runs holds the watchdog, and a script it runs is
    // checked against the turn's gate and marks its taint bit.
    readonly relay?: TurnRelay;
    readonly taint: TurnTaint;
    // Messages steered into the running turn, sent as OpenCode steers; `closeSteering` ends admission once the turn is
    // done, so a message arriving later becomes the next turn instead.
    readonly steering?: AsyncIterable<string>;
    readonly closeSteering?: () => void;
    // Whether the turn publishes the slash commands OpenCode offers here and runs a `/name` prompt as one.
    readonly commands?: boolean;
    // The turn's MCP servers, mounted for the turn under its conversation's own names (opencode-mcp.ts); it sees no other
    // conversation's.
    readonly mounts: OpenCodeMounts;
    // Standing instructions, set as the session's own instruction entry and set again by every message: added to
    // OpenCode's base prompt, or, with `replacesBase`, the whole of it.
    readonly system?: string;
    // Images already read off disk, sent as native parts rather than named as paths in the prompt; read in the adapter
    // so an unreadable one falls back to a prompt note.
    readonly images?: readonly PromptFile[];
    // A sealed request (agent-request.ts `policy.sealed`): every tool denied, and its session deleted once it answered,
    // since nothing resumes it.
    readonly sealed?: true;
    // The turn's hard cap in place of the runner's default (the owner's setting), and a local server's longer waits.
    readonly limits?: TurnLimits;
    readonly signal: AbortSignal;
    // Set where the turn outlives the daemon, or an earlier daemon started it (held/held-session.ts).
    readonly held?: HeldSession;
}

// The session's own instruction entry the turn's standing instructions ride in; one key, replaced by every message.
const INSTRUCTIONS_KEY = "intentic";

// The session the turn runs on, said before any of its events; `created` when this turn made it, and what the session
// had spent before this turn (its running total), so what OpenCode spends for it beyond the turn's steps is counted.
export interface TurnSession {
    readonly type: "intentic.session";
    readonly sessionId: string;
    readonly created: boolean;
    readonly spent?: TurnTokens;
}
export type OpenCodeTurnEvent = OpenCodeEvent | RaisedFrame | TurnSession | HandedOver;
export type OpenCodeRunner = (turn: OpenCodeTurn) => AsyncIterable<OpenCodeTurnEvent>;

// A turn's session and the subagent sessions its subagent calls open beneath it, each naming its parent: a subagent's
// work reaches the turn instead of being dropped as another session's, keeps the turn's watchdog fed, and answers to the
// rules its parent does, since its asks carry its own session id. Also the background shells the family started, whose
// endings are the turn's business though their events name no session, as is a form an MCP server it mounted raises
// (`apps`), which names one that is none.
const sessionFamily = (root: string, judge: SessionJudge, judges: SessionJudges, apps: TurnReading["apps"], judged = true) => {
    const members = new Set<string>();
    const shells = new Set<string>();
    let answers = judged;
    const join = (session: string): void => {
        members.add(session);
        if (answers) {
            judges.register(session, judge);
        }
    };
    join(root);
    return {
        // Whose an event is: the turn's own session's, one of its subagents', one of its background shells', or no
        // concern of this turn's.
        whose: (event: OpenCodeEvent): "own" | "subagent" | "shell" | undefined => {
            if (event.type === "shell.exited" || event.type === "shell.deleted") {
                return shells.delete(event.data.id) ? "shell" : undefined;
            }
            if (event.type === "session.created" && event.data.parentID !== undefined && members.has(event.data.parentID)) {
                join(event.data.sessionID);
            }
            if (event.type === "form.created" && isAppForm(event.data.form)) {
                return appAsking(apps, event.data.form) === undefined ? undefined : "own";
            }
            const session = sessionOf(event);
            if (session === undefined || !members.has(session)) {
                return undefined;
            }
            // A shell call's own shell: its id rides the call's progress, and it stays the turn's until it exits.
            if (event.type === "session.tool.progress" && typeof event.data.metadata["shellID"] === "string") {
                shells.add(event.data.metadata["shellID"]);
            }
            return session === root ? "own" : "subagent";
        },
        // Shells still running.
        shells: (): ReadonlySet<string> => shells,
        // The family's sessions, its own first.
        members: (): ReadonlySet<string> => members,
        // Answers for the family from here on, where it did not from the start: a turn that goes on with sessions an earlier
        // daemon left first reads what they have done meanwhile, so what they ask is drawn after it.
        judge: (): void => {
            answers = true;
            for (const member of members) {
                judges.register(member, judge);
            }
        },
        // The judges die with their phase; a later permission belongs to no session judging it and gets the standing yes
        // (opencode-permissions.ts answerPermission).
        release: (): void => {
            for (const member of members) {
                judges.release(member);
            }
        },
    };
};

const interrupt = async (c: OpenCodeClient, sessionId: string): Promise<void> => {
    // a refused interrupt leaves the session ending on its own events or the watchdog
    await c.session.interrupt({ sessionID: sessionId }).catch(() => {});
};

// xAI's named alternatives in a model-not-found rejection, chat models only; none for any other failure.
const modelSuggestions = (message: string): string[] => (isModelInvalid(message) ? parseModelSuggestions(message).filter(isChatModel) : []);

// The steering a turn borrows, pumped onto its queue; `close` ends admission and resolves once every message that made
// it in before then is on the queue.
interface TurnSteering {
    open: boolean;
    readonly close: () => Promise<void>;
}

const pumpSteering = (turn: OpenCodeTurn, queue: TurnQueue): TurnSteering | undefined => {
    const steering = turn.steering;
    if (steering === undefined) {
        return undefined;
    }
    const pumped = (async () => {
        for await (const text of steering) {
            queue.push({ type: "intentic.steer", text });
        }
    })();
    const state: TurnSteering = {
        open: true,
        close: async () => {
            state.open = false;
            turn.closeSteering?.();
            // a relay that failed has nothing left to hand over
            await pumped.catch(() => {});
        },
    };
    return state;
};

// What reading one turn holds: the session it drives, the clock and queue it reads under, the family it reads for, the
// steering it takes, and the xAI self-heal it may spend once.
interface Consumed {
    readonly turn: OpenCodeTurn;
    readonly reading: TurnReading;
    readonly progress: TurnProgress;
    readonly family: ReturnType<typeof sessionFamily>;
    // Asks the pane commands of the family's shells back as jobs (opencode-turn.ts backgroundWaitOver).
    readonly handBack: () => Promise<readonly string[]>;
    readonly steering: TurnSteering | undefined;
    // Re-prompts on one of xAI's suggested models after a rejection naming them; undefined once spent or never offered.
    heal: ((suggestions: string[]) => Promise<void>) | undefined;
    // A mounted tool's key as the daemon spells an MCP call, for what its result brings in (opencode-mcp.ts).
    readonly outsideName: (raw: string) => string;
    // Everything the session did before this daemon came is read: the turn answers for it from here on.
    readonly goOn: () => Promise<void>;
}

// Whether the turn is done waiting once its own work ended. Its steering closes last, and a message that made it in
// before that is sent, so the turn goes on with it rather than dropping it.
const finished = async (consumed: Consumed, progress: TurnProgress): Promise<boolean> => {
    if (settling(progress, consumed.family.shells().size, consumed.reading.clock) === "wait") {
        return false;
    }
    if (consumed.steering?.open !== true) {
        return true;
    }
    await consumed.steering.close();
    return !consumed.reading.queue.waiting();
};

// The follow-up wait passed with nothing new: a turn that was waiting on its background shells has waited its longest
// (opencode-turn.ts backgroundWaitOver); any other looks again at whether it is done.
const settled = async (consumed: Consumed, progress: TurnProgress): Promise<boolean> => {
    progress.followUpUntil = undefined;
    if (!progress.ownEnded || progress.running.size > 0) {
        return false;
    }
    return progress.backgroundUntil === undefined ? finished(consumed, progress) : backgroundWaitOver(progress, consumed.reading.clock, consumed.handBack);
};

// What an expired watchdog means for the turn, coded as every loop's is (turn-watchdog.ts expiredFrame).
const expired = (consumed: Consumed, label: string): HandedOver => ({
    type: "intentic.failed",
    frame: expiredFrame(consumed.reading.clock, (why) => `${label} turn on the OpenCode loop timed out: ${why}.`),
});

// The turn's own session's ending, where it ends the turn: an interruption the turn did not ask for is a failure naming
// why; a failure xAI named alternatives for is healed once instead.
const ownEnding = async (consumed: Consumed, item: OpenCodeEvent, label: string): Promise<"healed" | undefined> => {
    if (item.type === "session.execution.failed" && consumed.heal !== undefined) {
        const suggestions = modelSuggestions(errorDetail(item.data.error));
        if (suggestions[0] !== undefined) {
            const healing = consumed.heal;
            consumed.heal = undefined;
            // Said before this daemon came, with the session at work again since: the one before asked it again.
            await (consumed.reading.held?.superseded(item) === true ? undefined : healing(suggestions));
            return "healed";
        }
    }
    if (item.type === "session.execution.interrupted" && !consumed.turn.signal.aborted) {
        throw new Error(`OpenCode stopped the ${label} turn (${item.data.reason}).`);
    }
    return undefined;
};

// What the daemon does for the items it queued for itself: a steer sent, a read-back started, a form found standing put
// on a card, a settled one's card taken down; a wake only has the turn look again at whether it is done.
const daemonItem = async (consumed: Consumed, progress: TurnProgress, item: DaemonItem): Promise<void> => {
    switch (item.type) {
        case "intentic.steer":
            // A stopped turn sends nothing more: a steer now would start an execution nobody is reading.
            if (!consumed.turn.signal.aborted) {
                await sendSteer(consumed.reading, progress, item.text);
            }
            return;
        case "intentic.resumed":
            void readBack(consumed.reading, progress);
            return;
        case "intentic.form":
            answerForm(consumed.reading, progress, item.form);
            return;
        case "intentic.form-settled":
            formSettled(progress, item.formID);
            return;
        case "intentic.caught-up":
            await consumed.goOn();
            return;
        case "intentic.wake":
            return;
    }
};

// Reads one turn's session family until its work is done. The turn's own session ends each execution with one of three
// events; a success is the end unless something the turn started is still to report (a background shell, a subagent, a
// steer on its way, a form on a card), in which case OpenCode wakes the session again when it does, and the turn waits
// for that execution too. The setup/cleanup owner keeps its runtime leased throughout.
async function* consumeTurn(consumed: Consumed): AsyncGenerator<OpenCodeTurnEvent> {
    const { turn, reading } = consumed;
    const { sessionId, queue, clock } = reading;
    const label = openCodeBackendLabel(turn.provider);
    const { progress } = consumed;
    const { held } = reading;
    // Nothing is over while what the session did without this daemon is still being read.
    const next = () => queue.next(clock, held?.behind === true ? undefined : progress.followUpUntil);
    for (;;) {
        const item = await (held === undefined ? next() : held.next(next));
        if (item === EXPIRED) {
            // Named by the loop that actually ran it: Gemini and Grok turns run on OpenCode whatever loop the
            // conversation's card names.
            const over = expired(consumed, label);
            await held?.closing(over.frame);
            await interrupt(reading.client, sessionId);
            await held?.passed();
            yield over;
            return;
        }
        if (item === SETTLED) {
            if (await settled(consumed, progress)) {
                return;
            }
            continue;
        }
        if (item instanceof Error) {
            // The server's stream ended, so nothing will say this turn ended: only this turn's own stop explains that.
            if (turn.signal.aborted) {
                return;
            }
            throw new Error(`${label} stopped sending events before the turn ended.`);
        }
        // A card the judge raised goes out as it came; it is the daemon's own doing, not OpenCode's activity.
        if (item.type === "intentic.frame") {
            yield item;
            continue;
        }
        if (isDaemonItem(item)) {
            await daemonItem(consumed, progress, item);
        } else if ((yield* ownEvent(consumed, progress, item, label)) === "ended") {
            return;
        }
        if (held?.behind !== true && progress.ownEnded && progress.running.size === 0 && (await finished(consumed, progress))) {
            return;
        }
    }
}

// One of OpenCode's events for the turn: its bookkeeping, then the event itself for the frames. "ended" once the turn's
// own session ended it (a failure, an interruption, a retry handed over).
async function* ownEvent(
    consumed: Consumed,
    progress: TurnProgress,
    item: OpenCodeEvent,
    label: string,
): AsyncGenerator<OpenCodeTurnEvent, "ended" | undefined> {
    const { reading } = consumed;
    const { sessionId, clock, held } = reading;
    if (heardBefore(progress, item)) {
        return undefined;
    }
    clock.touch();
    const session = sessionOf(item);
    noteExecution(progress, item, sessionId);
    noteInbox(progress, item, sessionId);
    if (item.type === "session.inbox.enqueued" && held?.steer(item.data.inboxID) === true) {
        progress.steers.add(item.data.inboxID);
    }
    noteCall(progress, item, clock);
    noteOutside(progress, item, consumed.outsideName, consumed.turn.taint.mark);
    // A background shell or subagent that ended after the turn's own work did is what the session is woken with, once
    // nothing else in the family is still running (a subagent's own shell exits mid-run, and a sibling may still work).
    const backgroundEnded = item.type === "shell.exited" || item.type === "shell.deleted" || (session !== sessionId && isExecutionEnd(item));
    if (backgroundEnded && progress.ownEnded && progress.running.size === 0) {
        progress.followUpUntil = Date.now() + FOLLOW_UP_MS;
        if (consumed.family.shells().size === 0) {
            progress.backgroundUntil = undefined;
        }
    }
    if (item.type === "form.created") {
        // One raised before this daemon came is asked about if it still stands once the turn has caught up (goOn).
        if (held?.behind !== true) {
            answerForm(reading, progress, item.data.form);
        }
        return undefined;
    }
    if (session === sessionId) {
        const handed = ownHandover(progress, item, sessionId, clock);
        // A model asked in vain while no daemon was there says nothing of the model, whose requests may go through the daemon:
        // the next try does.
        const unmet = held?.behind === true && handed?.frame.kind === "error" && handed.frame.code === "provider-outage";
        if (handed !== undefined && !unmet && held?.superseded(item) !== true) {
            await held?.closing(handed.frame);
            await interrupt(reading.client, sessionId);
            // The event is filed as every one is (a retry, a compaction), then the turn ends on why it was stopped.
            yield item;
            await held?.passed();
            yield handed;
            return "ended";
        }
        if ((await ownEnding(consumed, item, label)) === "healed") {
            return undefined;
        }
    }
    if (item.type !== "shell.exited" && item.type !== "shell.deleted") {
        yield item;
    }
    return session === sessionId && (item.type === "session.execution.failed" || item.type === "session.execution.interrupted") ? "ended" : undefined;
}

// The session a turn runs on: the one it resumes, set up for this message, else a new one, named on creation so
// OpenCode skips auto-titling (an extra model call per unnamed session). Answers what the session had spent so far.
const sessionFor = async (
    c: OpenCodeClient,
    turn: OpenCodeTurn,
    rules: readonly PermissionRule[],
    variant: string | undefined,
): Promise<{ id: string; created: boolean; spent: TurnTokens | undefined }> => {
    const model =
        turn.model === undefined || turn.model === ""
            ? undefined
            : { providerID: turn.provider, id: turn.model, ...opt("variant", variant) };
    const agent = turn.replacesBase === true ? OPENCODE_AGENTS[turn.agent] : turn.agent;
    if (turn.sessionId === undefined) {
        const created = await c.session.create({
            location: { directory: turn.cwd },
            title: "intentic conversation",
            agent,
            ...opt("model", model),
            permissions: [...rules],
        });
        return { id: created.id, created: true, spent: tokensOf(created.tokens, created.cost) };
    }
    const sessionID = turn.sessionId;
    // A session keeps its rules, agent and model; each message sets the ones it runs with.
    await c.session.update({ sessionID, permissions: [...rules] });
    await c.session.switchAgent({ sessionID, agent });
    if (model !== undefined) {
        await c.session.switchModel({ sessionID, model });
    }
    // a total that cannot be read leaves only the steps' own spend counted, as before
    const info = await c.session.get({ sessionID }).catch(() => undefined);
    return { id: sessionID, created: false, spent: info === undefined ? undefined : tokensOf(info.tokens, info.cost) };
};

// Sets or clears the session's standing instructions for this message.
const instruct = async (c: OpenCodeClient, sessionID: string, turn: OpenCodeTurn, created: boolean): Promise<void> => {
    if (turn.system !== undefined) {
        await c.session.instructions.entry.put({ sessionID, key: INSTRUCTIONS_KEY, value: turn.system });
    } else if (!created) {
        // a session that never had the entry has nothing to clear
        await c.session.instructions.entry.remove({ sessionID, key: INSTRUCTIONS_KEY }).catch(() => {});
    }
};

// Sends the turn's message: as the command it names, its notes first as context its execution takes in, or as a prompt.
const sendPrompt = async (c: OpenCodeClient, sessionID: string, turn: OpenCodeTurn, commands: readonly AgentCommand[], held: HeldMessage | undefined): Promise<void> => {
    const files = turn.images === undefined ? undefined : [...turn.images];
    const command = commandIn(turn.prompt, commands);
    const id = await held?.sending(command !== undefined);
    await held?.settled();
    if (command === undefined) {
        await c.session.prompt({ sessionID, text: turn.prompt, ...opt("id", id), ...opt("files", files) });
        return;
    }
    if (command.notes !== "") {
        await c.session.synthetic({ sessionID, text: command.notes, resume: false });
    }
    await c.session.command({ sessionID, name: command.name, text: command.text, ...opt("files", files) });
};

// The judge a turn's sessions answer to: its rulebook, its cards, its hold on the watchdog, and in `default` mode the
// per-tool card.
const judgeOf = (turn: OpenCodeTurn, sessionId: string, queue: TurnQueue, clock: TurnWatchdog, held: HeldMessage | undefined): SessionJudge => {
    const push = (frame: AgentEvent): void => raiseOn(queue, held, frame);
    const via = { push, hold: clock.hold };
    const { person } = turn;
    return {
        gate: turn.gate,
        ...via,
        ...opt("settled", held === undefined ? undefined : () => held.settled()),
        ...opt("allowedTools", turn.allowedTools),
        ...opt("role", turn.role),
        ...opt("shell", turn.shell?.(sessionId, push)),
        ...opt("approve", person === undefined || turn.approves !== true ? undefined : (ask: PermissionAsk) => person.approve(callAskOf(ask), via)),
    };
};

// A message an earlier daemon's loop was done with (held/held-message.ts), read again for what the loops after it stand on:
// its words, its spend, its calls. The session is told nothing, and nothing is asked.
async function* readAgain(turn: OpenCodeTurn, held: HeldMessage, sent: SentMessage, judges: SessionJudges, timeouts: TurnTimeouts): AsyncGenerator<OpenCodeTurnEvent> {
    const progress = turnProgress();
    const clock = turnWatchdog(timeouts);
    const family = sessionFamily(sent.sessionId, { gate: turn.gate, push: () => undefined, hold: clock.hold }, judges, undefined, false);
    yield sessionSaid(sent.sessionId, sent);
    for await (const event of held.again()) {
        const whose = event.type === "form.created" ? undefined : family.whose(event);
        // A failure with more after it was healed (healOf).
        if (whose === undefined || whose === "shell" || heardBefore(progress, event) || (event.type === "session.execution.failed" && held.superseded(event))) {
            continue;
        }
        noteCall(progress, event, clock);
        noteOutside(progress, event, mcpToolNameOf(turn.mounts), turn.taint.mark);
        yield event;
    }
    if (sent.handed !== undefined) {
        yield { type: "intentic.failed", frame: sent.handed };
    }
}

const sessionSaid = (sessionId: string, { created, spent }: { readonly created: boolean; readonly spent?: TurnTokens | undefined }): TurnSession => ({
    type: "intentic.session",
    sessionId,
    created,
    ...opt("spent", spent),
});

// Runs on a leased client; even setup before the session has a judge belongs to this turn's server lifetime.
async function* runOpenCodeTurn(
    openCode: OpenCodeService,
    lease: OpenCodeLease,
    turn: OpenCodeTurn,
    timeouts: TurnTimeouts,
): AsyncGenerator<OpenCodeTurnEvent> {
    const c = lease.client;
    const held = await turn.held?.nextMessage(lease.tapped);
    // What an earlier daemon told the session, this one does not say again.
    const sent = held?.sent;
    if (held?.over === true && sent !== undefined) {
        yield* readAgain(turn, held, sent, openCode.judges, timeouts);
        return;
    }
    let family: ReturnType<typeof sessionFamily> | undefined;
    let route: ShellRoute | undefined;
    const progress = turnProgress();
    let unwatchAbort = (): void => {};
    let stopListening = (): void => {};
    let detachRelay = (): void => {};
    let unmount = async (): Promise<void> => {};
    let sealedSession: string | undefined;
    let steering: TurnSteering | undefined;
    // The interrupt a Stop sent; the turn's judges stay in place until OpenCode has taken it, since an ask from a session
    // nobody judges is answered with the standing yes.
    let stopping: Promise<void> | undefined;
    try {
        const { mounts, provider } = turn;
        await (sent === undefined && turn.sessionId !== undefined ? lease.alone?.(turn.sessionId) : undefined);
        const variant = turn.model === undefined ? undefined : openCode.variant(provider, turn.model, turn.effort);
        const session = sent === undefined ? await sessionFor(c, turn, sessionRulesOf(turn, mounts), variant) : { id: sent.sessionId, created: sent.created, spent: sent.spent };
        const sessionId = session.id;
        sealedSession = turn.sealed === true ? sessionId : undefined;
        const queue = turnQueue();
        // whenAborted also handles a signal aborted before the session id existed. The queue is woken too: a turn waiting
        // on a background shell has no execution for OpenCode to say it interrupted, so nothing else would end the wait.
        unwatchAbort = whenAborted(turn.signal, () => {
            stopping = interrupt(c, sessionId);
            queue.lose(new Error("The turn was stopped."));
        });
        await (sent === undefined ? instruct(c, sessionId, turn, session.created) : undefined);
        if (turn.env !== undefined && turn.sealed !== true) {
            await c.session.environment({ sessionID: sessionId, variables: { ...turn.env } });
        }
        const clock = turnWatchdog(turnTimeoutsFor(timeouts, turn.limits ?? {}));
        detachRelay = attachRelay(turn, queue, clock, held);
        const judge = judgeOf(turn, sessionId, queue, clock, held);
        route = judge.shell;
        // A sealed request mounts nothing, whatever its conversation's own turn has mounted.
        const apps = turn.sealed === true ? undefined : { mounts, directory: turn.cwd };
        const own = sessionFamily(sessionId, judge, openCode.judges, apps, sent === undefined);
        family = own;
        // Listening starts before the prompt, so none of the session's events is missed; the stream itself is the
        // server's, open since it booted.
        stopListening = listenFor(lease, own, queue, apps, held);
        await held?.begin({ sessionId, created: session.created, spent: session.spent }, queueing(own, queue, "tape"));
        unmount = await openCode.mount(turn.cwd, turn.sealed === true ? [] : mcpServersOf(mounts), sent !== undefined);
        yield sessionSaid(sessionId, session);
        const commands = turn.commands === true && turn.sealed !== true ? await commandsAt(c, turn.cwd) : [];
        if (commands.length > 0) {
            yield { type: "intentic.frame", frame: { kind: "commands", items: commands } };
        }
        const prompt = async (): Promise<void> => {
            // A Stop during setup interrupted a session with nothing running yet; a prompt sent now would start an
            // execution that outlives the turn, unjudged once it lets go.
            if (turn.signal.aborted) {
                return;
            }
            await sendPrompt(c, sessionId, turn, commands, held);
            // Stopped while the prompt went out: that interrupt may have reached the session before this execution did.
            if (turn.signal.aborted) {
                stopping = interrupt(c, sessionId);
            }
        };
        await (sent === undefined ? prompt() : undefined);
        clock.touch();
        steering = pumpSteering(turn, queue);
        const reading: TurnReading = { client: c, sessionId, queue, clock, person: turn.person, ...opt("apps", apps), members: own.members, signal: turn.signal, ...opt("held", held) };
        yield* consumeTurn({
            turn,
            reading,
            progress,
            family: own,
            handBack: () => handBack(route),
            steering,
            heal: healOf(openCode, c, provider, sessionId, prompt),
            outsideName: mcpToolNameOf(mounts),
            goOn: async () => {
                held?.caughtUp();
                own.judge();
                turn.held?.stands();
                await lease.reread?.();
                for (const form of await standingForms(reading)) {
                    answerForm(reading, progress, form);
                }
                // A question nobody waits on any more: whoever asked gave up, or went with the last daemon. Where a call still
                // runs, it may be the one that asks again, and what it does not ask comes down with the turn.
                for (const requestId of held?.calling === true ? [] : (turn.held?.unasked(["question"]) ?? [])) {
                    raiseOn(queue, held, { kind: "resolved", requestId });
                }
            },
        });
        await held?.closing();
        await held?.passed();
    } finally {
        unwatchAbort();
        // A turn that ended any other way than settling still closes its steering, so a later message is the next turn.
        await steering?.close();
        stopListening();
        closeForms(progress);
        detachRelay();
        await stopping;
        await leaveTurn(c, turn, family, { waited: progress.backgroundOver, route });
        await unmount();
        // a session that could not be deleted holds one answered request and nothing to resume
        await (sealedSession === undefined ? undefined : c.session.remove({ sessionID: sealedSession }).catch(() => {}));
    }
}

// The daemon's servers attached to this message: their frames on its queue in order with OpenCode's, their calls holding
// its watchdog, their scripts consulted against its gate; detached as the message ends, so the next phase's attach takes
// over and anything a tool does in between waits in the relay.
const attachRelay = (turn: OpenCodeTurn, queue: TurnQueue, clock: TurnWatchdog, held: HeldMessage | undefined): (() => void) =>
    turn.relay?.attach({
        push: (frame) => raiseOn(queue, held, frame),
        hold: clock.hold,
        guard: { gate: turn.gate, taint: turn.taint },
    }) ?? (() => {});

// Puts one of the server's events on the turn's queue where it is the turn's, and answers what it put there. An MCP
// server's form names no session and goes to one turn alone, which only the server's own stream can say (opencode-events.ts
// takes), so a turn that reads a tape leaves it to that. That one is settled is heard whoever mounted its server, since the
// event names the form and not the server.
const queueing =
    (own: ReturnType<typeof sessionFamily>, queue: TurnQueue, from: "stream" | "tape") =>
    (event: OpenCodeEvent | CaughtUp): OpenCodeEvent | DaemonItem | undefined => {
        const item = queuedAs(own, event, from);
        if (item !== undefined) {
            queue.push(item);
        }
        return item;
    };

const queuedAs = (own: ReturnType<typeof sessionFamily>, event: OpenCodeEvent | CaughtUp, from: "stream" | "tape"): OpenCodeEvent | DaemonItem | undefined => {
    if (event.type === "intentic.caught-up") {
        return event;
    }
    if (event.type === "form.created" && from === "tape" && isAppForm(event.data.form)) {
        return undefined;
    }
    if ((event.type === "form.replied" || event.type === "form.cancelled") && (isAppForm(event.data) || own.whose(event) !== undefined)) {
        return { type: "intentic.form-settled", formID: event.data.id };
    }
    return own.whose(event) === undefined ? undefined : event;
};

// The turn's own reading of the server's one stream: its family's events, the stream's loss, and its reopening. A turn that
// reads them from its tape keeps the stream's as a second copy, for a tape that ends before the turn does.
const listenFor = (lease: OpenCodeLease, own: ReturnType<typeof sessionFamily>, queue: TurnQueue, apps: TurnReading["apps"], held: HeldMessage | undefined): (() => void) => {
    const queued = queueing(own, queue, "stream");
    return lease.listen({
        takes: (form) => appAsking(apps, form) !== undefined,
        event: (event) => {
            if (held === undefined || (event.type === "form.created" && isAppForm(event.data.form))) {
                queued(event);
            } else {
                held.heardBeside(event, own.members().has(sessionOf(event) ?? ""));
            }
        },
        lost: queue.lose,
        resumed: () => queue.push({ type: "intentic.resumed" }),
    });
};

// xAI names the account's valid models when it rejects a stale or renamed id: they are recorded and the same session
// asked again once on the first of them; a second failure falls through as a real error. xAI's only: Google must never
// silently substitute another model.
const healOf = (
    openCode: OpenCodeService,
    c: OpenCodeClient,
    provider: string,
    sessionId: string,
    prompt: () => Promise<void>,
): ((suggestions: string[]) => Promise<void>) | undefined =>
    provider === OPENCODE_XAI_PROVIDER
        ? async (suggestions) => {
              await openCode.recordModels(suggestions);
              await c.session.switchModel({ sessionID: sessionId, model: { providerID: OPENCODE_XAI_PROVIDER, id: suggestions[0] ?? "" } });
              await prompt();
          }
        : undefined;

export const createOpenCodeRunner = (openCode: OpenCodeService, timeouts: TurnTimeouts = DEFAULT_TURN_TIMEOUTS): OpenCodeRunner =>
    async function* (turn) {
        const lease = await openCode.acquire({ providerID: turn.provider, ...opt("modelID", turn.model) }, turn.cwd);
        try {
            yield* runOpenCodeTurn(openCode, lease, turn, timeouts);
        } finally {
            lease.release();
        }
    };

// Google's own NOT_FOUND sentence. The translator lists models from its built-in catalog, not per account, so a model it
// lists can still be one Google does not offer these accounts; Google answers 404 with this sentence. Coded
// `model-unavailable`, which hides the model from the picker for a day (usage/provider-refusals.ts `plan`) instead of a
// bare sentence that names no model and invites the same send again.
const GOOGLE_NOT_FOUND = /requested entity was not found/i;

const googleRefusalFrame = (provider: string, model: string | undefined, message: string): AgentEvent | undefined =>
    provider === OPENCODE_GEMINI_PROVIDER && model !== undefined && model !== "" && GOOGLE_NOT_FOUND.test(message)
        ? modelUnavailableFrame(
              model,
              `Google refused ${model} for this sandbox's Google accounts ("${message}"): the translator lists it, but Google does not offer it to them.`,
          )
        : undefined;

// What a turn's frames are read against beyond its view: who its failures are coded against.
interface StreamContext {
    readonly view: TurnView;
    readonly target: FailureTarget;
    // The turn outlives the daemon (held/held-session.ts), and with the daemon go the model's answers that stream through it.
    readonly held?: true;
}

// A turn's spend: each model step's (an agentic turn has several), and its own session's running total, which also
// holds what OpenCode spent for the session beyond its steps (a title, a compaction).
const turnSpend = () => {
    const usage = usageTotals();
    let before: TurnTokens | undefined;
    let after: TurnTokens | undefined;
    const steps: TurnTokens[] = [];
    return {
        usage,
        // What the session had spent before this turn.
        from: (spent: TurnTokens | undefined): void => {
            before = spent;
        },
        // One of the turn's own session's steps, and its running total as it moves.
        step: (tokens: TurnTokens, key: string): void => {
            steps.push(tokens);
            usage.add(tokens, key);
        },
        total: (tokens: TurnTokens): void => {
            after = tokens;
        },
        frame: (): AgentEvent | undefined => {
            if (before !== undefined && after !== undefined) {
                usage.add(unreportedTokens(before, after, steps), "unreported");
            }
            return usage.frame();
        },
    };
};

// What the runner says besides OpenCode's events: a card, a failure it handed over (which ends the turn), the session.
function* runnerEvent(
    event: RaisedFrame | HandedOver | TurnSession,
    capture: TurnCapture,
    spend: ReturnType<typeof turnSpend>,
): Generator<AgentEvent, "ended" | undefined> {
    switch (event.type) {
        case "intentic.frame":
            yield event.frame;
            return undefined;
        case "intentic.failed":
            yield event.frame;
            capture.errored = true;
            return "ended";
        case "intentic.session":
            capture.sessionId = event.sessionId;
            spend.from(event.spent);
            if (event.created) {
                yield { kind: "session", sessionId: event.sessionId };
            }
            return undefined;
    }
}

// Normalizes one turn's OpenCode events onto AgentEvents, returning what it captured (the plan phase reads this off
// `yield*`). `holdText` accumulates text into one `plan` frame instead of streaming deltas; ends where the runner ends
// the turn, without emitting the terminal `done`.
async function* streamTurn(
    events: AsyncIterable<OpenCodeTurnEvent>,
    context: StreamContext,
    holdText = false,
): AsyncGenerator<AgentEvent, TurnCapture> {
    const capture: TurnCapture = {};
    const spend = turnSpend();
    const cards = toolCards(context.view);
    // The subagents this turn's calls start, and their sessions' events put under those calls.
    const subagents = openCodeSubagents(cards, spend.usage);
    const prose = openCodeProse(capture, holdText, context.held === true);

    for await (const event of events) {
        if (event.type === "intentic.frame" || event.type === "intentic.failed" || event.type === "intentic.session") {
            if ((yield* runnerEvent(event, capture, spend)) === "ended") {
                return capture;
            }
            continue;
        }
        const session = sessionOf(event);
        if (session !== undefined && capture.sessionId !== undefined && session !== capture.sessionId) {
            yield* subagents.child(event, session);
            continue;
        }
        switch (event.type) {
            case "session.text.delta":
                yield* prose.said("delta", event.data, event.data.delta);
                break;
            case "session.text.ended":
                yield* prose.ended("delta", event.data, event.data.text);
                break;
            case "session.reasoning.delta":
                yield* prose.said("thinking", event.data, event.data.delta);
                break;
            case "session.reasoning.ended":
                yield* prose.ended("thinking", event.data, event.data.text);
                break;
            case "session.step.ended":
                spend.step(stepTokens(event), event.id);
                break;
            case "session.usage.updated":
                spend.total(tokensOf(event.data.tokens, event.data.cost));
                break;
            case "session.execution.failed":
                yield executionErrorFrame(event.data.error, context.target);
                capture.errored = true;
                return capture;
            default: {
                if (event.type === "session.tool.called") {
                    prose.called();
                } else if (event.type === "session.retry.scheduled") {
                    yield* prose.again(event.data.assistantMessageID);
                }
                const notice = sessionNotice(event);
                if (notice !== undefined) {
                    yield notice;
                } else if (isToolEvent(event)) {
                    yield* cards.frames(event);
                    yield* subagents.call(event);
                }
            }
        }
    }
    const total = spend.frame();
    if (total !== undefined) {
        yield total;
    }
    return capture;
}

// The words a turn's system text carries: a sealed request's system prompt (the whole of what it is told besides its
// prompt), else the turn's own composition (system-prompt.ts): a prompt that replaces the base (the owner's own under
// `custom`, or the one paragraph a small window takes), or the daemon's additions to OpenCode's own base.
const systemOf = (request: AgentRequest): string | undefined =>
    request.policy.sealed === true ? request.spec.systemPrompt : (request.spec.systemPrompt ?? request.spec.systemAppend);

// Whether the turn's system text replaces OpenCode's base prompt rather than adding to it.
const replacesBase = (request: AgentRequest): boolean => request.spec.systemPrompt !== undefined;

// The environment the session's shell runs with, whole, since OpenCode's `session.environment` replaces rather than
// adds: the daemon's own, the turn's cli-kind credentials, the conversation's workload stamp, then the heavy-command
// lane the shell's programs are queued by (vendor-shell-env.ts), as a Codex turn's shell gets them.
const turnEnv = async (request: AgentRequest): Promise<Record<string, string>> => {
    const base = {
        ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
        ...request.tools.cliEnv,
        ...(request.spec.conversationId === undefined ? {} : workloadStamp(request.spec.conversationId)),
    };
    return { ...base, ...(await vendorShellEnv(request.tools, base)) };
};

// An ask the rulebook let through, as a person reads it on the per-tool card. "Always" holds for the rest of this turn
// only: OpenCode would keep one as a rule for the whole project, which every later ask there would skip, the owner's
// rulebook included, so it is never passed on.
const callAskOf = (ask: PermissionAsk): CallAsk => ({
    toolName: displayNameOf(ask.kind),
    reason: EACH_CALL,
    description: ask.resources.length === 0 ? undefined : ask.resources.join("\n"),
});

// What every message of one turn shares: everything but its words, pictures, session and agent.
interface TurnBase {
    readonly request: AgentRequest;
    readonly provider: string;
    readonly gate: CommandGuard;
    readonly taint: TurnTaint;
    // Who answers the turn's cards, one person for every message of it.
    readonly person: Person;
    readonly mounts: OpenCodeMounts;
    readonly env?: Readonly<Record<string, string>>;
    readonly shell?: OpenCodeTurn["shell"];
    // The turn's steering, lent to one phase at a time (agent-steering.ts steeringRelay).
    readonly steering?: () => SteeringChannel;
}

// The turn one OpenCode message runs as. Every message carries the same standing instructions, since a plan's two phases
// are two messages of one turn and the execute phase must not drop them. A planning phase lends its steering on (closing
// only its own channel, so a message arriving while the plan waits on its card reaches the execute phase); any other
// closes the turn's queue, so a message arriving after it is the next turn.
const openCodeTurnOf =
    (base: TurnBase) =>
    (
        message: {
            readonly prompt: string;
            readonly images: readonly PromptFile[];
            readonly sessionId: string | undefined;
            readonly agent: OpenCodeTurn["agent"];
        },
        channel?: SteeringChannel,
    ): OpenCodeTurn => {
        const { request } = base;
        const sealed = request.policy.sealed === true;
        return {
            prompt: message.prompt,
            ...opt("images", message.images.length > 0 ? message.images : undefined),
            ...opt("sessionId", message.sessionId),
            cwd: request.spec.cwd,
            ...opt("model", request.spec.model),
            provider: base.provider,
            agent: message.agent,
            ...opt("replacesBase", replacesBase(request) ? (true as const) : undefined),
            ...opt("effort", request.spec.effort),
            ...opt("env", base.env),
            gate: base.gate,
            ...opt("relay", sealed ? undefined : request.hooks.relay),
            taint: base.taint,
            ...opt("person", sealed ? undefined : base.person),
            ...opt("approves", request.policy.permissionMode === "default" ? true : undefined),
            ...opt("allowedTools", request.policy.allowedTools),
            ...opt("harnessProfile", request.spec.harnessProfile),
            ...opt("role", roleLimitsOf(request.policy)),
            ...opt("shell", sealed ? undefined : base.shell),
            ...opt("say", noticeVia(request.hooks.backgroundJobs)),
            ...opt("steering", channel?.steering),
            ...opt(
                "closeSteering",
                channel === undefined ? undefined : message.agent === "plan" ? channel.close : () => request.spec.steering?.close(),
            ),
            commands: !sealed,
            mounts: base.mounts,
            ...opt("system", systemOf(request)),
            ...opt("sealed", sealed ? (true as const) : undefined),
            ...opt("limits", turnLimitsOf(request.spec)),
            signal: request.signal,
            ...opt("held", sealed ? undefined : heldSessionOf(request.spec)),
        };
    };

// One phase's run, with the turn's steering lent to it for its length.
const phaseRun = (runner: OpenCodeRunner, base: TurnBase, turnOf: ReturnType<typeof openCodeTurnOf>) =>
    async function* (
        message: Parameters<ReturnType<typeof openCodeTurnOf>>[0],
        context: StreamContext,
        holdText = false,
    ): AsyncGenerator<AgentEvent, TurnCapture> {
        const channel = base.steering?.();
        try {
            return yield* streamTurn(runner(turnOf(message, channel)), context, holdText);
        } finally {
            // Leaving the channel open would park the steering pump on a promise nothing resolves.
            channel?.close();
        }
    };

// Plan flow over the shared skeleton: a read-only turn on the plan agent whose text becomes the plan, then execution on
// build resumed on the same session. Pictures ride the first planning message only; every later message resumes the
// session whose history already holds them.
const openCodePlan = (context: StreamContext, run: ReturnType<typeof phaseRun>, prompt: string, firstImages: readonly PromptFile[]): EmulatedPlan => {
    let images = firstImages;
    return {
        prompt: PLAN_PREAMBLE + prompt,
        async *plan(phasePrompt, sessionId) {
            const capture = yield* run({ prompt: phasePrompt, images, sessionId, agent: "plan" }, context, true);
            images = [];
            return planPhaseOf(capture);
        },
        execute: (sessionId, phasePrompt) => run({ prompt: phasePrompt, images: [], sessionId, agent: "build" }, context),
    };
};

// A transport failure, read by class and code (isFetchNetworkFailure) since Node and Bun word it differently, names
// neither what was unreachable nor why: said as the local OpenCode server, which the next turn boots afresh (opencode.ts).
const unreachableServer = (error: unknown, provider: string): string | undefined => {
    const transport = isFetchNetworkFailure(error) || (error as { readonly reason?: unknown } | undefined)?.reason === "Transport";
    if (!transport) {
        return undefined;
    }
    const cause = (error as { readonly cause?: unknown }).cause;
    const said = cause instanceof Error ? cause.message : networkCodeOf(error);
    return `The local OpenCode server that runs ${openCodeBackendLabel(provider)} turns could not be reached${said === undefined ? "" : ` (${said})`}. Send again: it is restarted for the next turn.`;
};

// An error frame as the chat gets it: an uncoded one that is Google's NOT_FOUND names the model it refused.
const surfaced = (event: AgentEvent, provider: string, model: string | undefined): AgentEvent =>
    event.kind === "error" && event.code === undefined ? (googleRefusalFrame(provider, model, event.message) ?? event) : event;

// What a turn that threw says: the local server it could not reach, or its own words, a model-not-found coded as the
// event path codes it, so the client reloads the catalog and drops the bad pinned model.
const thrownFrame = (message: string, provider: string, model: string | undefined): AgentEvent =>
    googleRefusalFrame(provider, model, message) ?? {
        kind: "error",
        message,
        ...opt("code", isModelInvalid(message) ? ("grok-model-invalid" as const) : undefined),
    };

// How a turn's shell commands run (shell/opencode-shell.ts): in the conversation's tmux session where tmux-run is in the image,
// with the environment names the session's own environment adds to the daemon's forwarded into the pane (a pane starts
// from the tmux server's environment, not the session's); secrets through the turn's seam. The panel is told of a pane
// once per turn, whichever phase or subagent ran the first command.
const shellOf = (request: AgentRequest, env: Readonly<Record<string, string>> | undefined): TurnBase["shell"] => {
    const forward = Object.keys(env ?? {}).filter((key) => env?.[key] !== process.env[key]);
    const panes = tmuxRunEnabled();
    const shown = new Set<string>();
    return (sessionId, push) => {
        const pane = panes ? shellPaneOf(sessionId, forward, request.spec.conversationId) : undefined;
        return shellRouteOf({
            ...opt("secrets", request.tools.secrets),
            ...opt("pane", pane),
            // A command the pane returned still running becomes a job the agent waits on, as a Claude Code turn's does.
            jobs: doorJobSeed(request),
            surfaced: () => {
                if (pane !== undefined && !shown.has(pane.session)) {
                    shown.add(pane.session);
                    push({ kind: "terminal", session: pane.session });
                }
            },
        });
    };
};

// What every message of the turn shares, built once.
const turnBaseOf = async (
    request: AgentRequest,
    provider: string,
    gate: Pick<TurnBase, "gate" | "taint">,
    mounts: OpenCodeMounts,
): Promise<TurnBase> => {
    const env = request.policy.sealed === true ? undefined : await turnEnv(request);
    return {
        request,
        provider,
        ...gate,
        person: personOfTurn(request),
        mounts,
        ...opt("env", env),
        ...opt("shell", request.policy.sealed === true ? undefined : shellOf(request, env)),
        // This run's one consumer of the steering queue; absent for a run with no queue.
        ...opt("steering", request.spec.steering === undefined ? undefined : steeringRelay(request.spec.steering)),
    };
};

// OpenCode's own plan agent proposes in its reply only, with no card of its own, so a plan turn is always the emulated
// one (plan-mode.ts), whatever modes the capability row honours for a turn that does not plan.
const PLANS_BY_EMULATION = { permissions: "plan" } as const;

// A provider's loop on OpenCode's `backend` provider; capability limits are declared in the contract's agent-catalog.ts.
// A hosted route's request names its own provider entry instead (opencode-routes.ts), so one loop serves them all.
export const createOpenCodeAgent = (runner: OpenCodeRunner, backend: string = OPENCODE_XAI_PROVIDER) => {
    async function* runOpenCodeAgent(request: AgentRequest<OpenCodeCredential>, held: HeldSession | undefined): AsyncGenerator<AgentEvent> {
        const provider = request.credential.kind === "opencode-route" ? request.credential.providerID : backend;
        // Pictures go to the model as pictures; everything else, including an unreadable picture, is named in the prompt
        // for the read tool.
        const attached = await loadAttachments(request.spec, true);
        const images: PromptFile[] = attached.images.map((image) => ({
            uri: `data:${image.mimeType};base64,${image.data}`,
            name: basename(image.path),
        }));
        const prompt = withFileNote(request.spec.prompt, [...attached.files, ...attached.unread]);
        // Turn's safety wiring (guard/turn-gate.ts): rulebook answered over OpenCode's permission channel, a hold parked
        // on a card while the runner holds its watchdog (the capability record says `rulebook: "approval"`). Releasing
        // the gate as the turn ends settles a card OpenCode moved on from (a refused sibling ask stops its session).
        const { gate, taint, release } = vendorTurnGate(request);
        // The turn's remote MCP servers, the same list Codex takes, mounted per phase by the runner.
        const mounts = openCodeMounts(request.spec.conversationId, request.tools.remote ?? []);
        const context: StreamContext = {
            view: { cwd: request.spec.cwd, toolName: mcpToolNameOf(mounts) },
            target: { provider, model: request.spec.model },
            ...opt("held", held === undefined ? undefined : (true as const)),
        };
        const base = await turnBaseOf(request, provider, { gate, taint }, mounts);
        const run = phaseRun(runner, base, openCodeTurnOf(base));
        const turn = planMode(
            PLANS_BY_EMULATION,
            request,
            () => openCodePlan(context, run, prompt, images),
            () => run({ prompt, images, sessionId: request.spec.sessionId, agent: "build" }, context),
            { followUp: (note, sessionId) => run({ prompt: note, images: [], sessionId, agent: "build" }, context), editChecks: OPENCODE.editChecks },
        );
        let surfacedError = false;
        try {
            for await (const event of turn) {
                surfacedError ||= event.kind === "error";
                yield surfaced(event, provider, request.spec.model);
            }
            // A card of the last daemon's that nothing waits on any more comes down with the turn.
            for (const requestId of held?.unasked(["plan", "question", "permission"]) ?? []) {
                yield { kind: "resolved", requestId };
            }
        } catch (error) {
            if (!request.signal.aborted) {
                held?.failing();
            }
            if (!surfacedError) {
                const message =
                    unreachableServer(error, provider) ?? (error instanceof Error ? error.message : `${openCodeBackendLabel(provider)} agent failed`);
                yield thrownFrame(message, provider, request.spec.model);
            }
        } finally {
            // This turn's outside-content bit and any card still open die with the turn (guard/turn-taint.ts).
            release();
            // A turn that never reached a phase (it failed first) still ends admission to its queue.
            request.spec.steering?.close();
        }
        yield { kind: "done" };
    }
    return (request: AgentRequest<OpenCodeCredential>): AsyncGenerator<AgentEvent> => {
        const held = heldSessionOf(request.spec);
        return held === undefined
            ? runOpenCodeAgent(request, undefined)
            : held.pulled(runOpenCodeAgent({ ...request, hooks: { ...request.hooks, cards: held.keepingPlans(request.hooks.cards) } }, held));
    };
};
