import { pathToFileURL } from "node:url";
import { type ContentBlock, type McpServer, methods, type PromptResponse, RequestError } from "@agentclientprotocol/sdk/unstable";
import { sessionUpdateEvent } from "@intentic/acp-events/events";
import { messageBlocks, proseBlocks } from "@intentic/acp-events/prose";
import { offeredChoice, recordOptions, thoughtFor } from "@intentic/acp-events/model";
import { noteMode, planModeOf, recordModes } from "@intentic/acp-events/modes";
import { sessionMissing } from "@intentic/acp-events/session-missing";
import { sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import { z } from "zod";
import { askForm, askPermission, type AskScope, noteCall } from "./asks.js";
import type { HarnessConnection } from "./connection.js";
import { hostModesFor } from "./posture.js";
import type { Run } from "./run.js";

// ONE TURN OVER A HARNESS'S CONNECTION: the session found or opened, its mode, model and effort settled, the prompt
// sent, and everything the agent says read into the chat's frames by the reading the sandbox daemon uses
// (@intentic/acp-events). The posture a conversation starts in is not the daemon's: there, the container is the boundary
// and a turn runs without asking. Here nothing stands between the agent and the reader's own files, so it asks until the
// reader says otherwise, once, for the conversation (posture.ts, asks.ts).

// What the protocol's auth_required refusal carries (-32000).
const AUTH_REQUIRED = RequestError.authRequired().code;

/** Whether a refusal says the harness is not signed in. */
export const needsSignIn = (error: RequestError): boolean => error.code === AUTH_REQUIRED;

export interface TurnAsk {
    readonly conversationId: string;
    readonly prompt: string;
    // Files that go with the words, as paths in the harness's place.
    readonly attachments: readonly string[];
    readonly sessionId: string | undefined;
    // The folder the harness works in, as its own place names it.
    readonly cwd: string;
    // The platform of that place: how its paths are read.
    readonly platform: NodeJS.Platform;
    // The tools it is offered beside its own (browser/server.ts), told to a harness that takes a server over HTTP.
    readonly mcpServers: readonly McpServer[];
    readonly model: string | undefined;
    readonly effort: string | undefined;
    // Whether this turn plans first; whether it asks at all is `allowsAll`, the conversation's own.
    readonly plans: boolean;
    // Whether the reader said yes to everything in this conversation, read at each ask since it can change meanwhile.
    readonly allowsAll: () => boolean;
    // The reader said so on a card of this turn.
    readonly allowAll: () => void;
    // Words given with an answer, said into this turn or kept for the next.
    readonly say: (text: string, when: `now` | `next`) => void;
    // The turn can be reached from outside from here on, until it ends.
    readonly onReach: (reach: TurnReach) => void;
    readonly signal: AbortSignal;
    // Told the session the turn runs on as soon as it is known, so a stop or a restart can name it.
    readonly onSession: (sessionId: string) => void;
    // A fresh request id for a card.
    readonly mintId: () => string;
}

/** What can be done to a turn while it runs. */
export interface TurnReach {
    // Says words into it; false when this agent cannot take any now, and they wait for the next turn.
    readonly steer: (prompt: string, attachments: readonly string[]) => Promise<boolean>;
    // Puts the agent in the mode the conversation's posture now asks for, and tells every window which that is.
    readonly repose: () => void;
}

export interface TurnOutcome {
    readonly sessionId: string | undefined;
    readonly ending: `settled` | `stopped` | `failed`;
    // Set on `failed` when the harness is not signed in: the reader's next step is a sign-in, not a retry.
    readonly signIn?: true;
}

const SESSION_TIMEOUT_MS = 60_000;
// How long a stopped turn waits for the agent to settle its prompt after the cancel, which is only a notice.
const STOP_GRACE_MS = 5_000;

// The session a turn runs on: the one this process already serves, the conversation's own resumed, or a new one. A
// session the harness no longer has is let go and a fresh one opened, said in the transcript: the rows stay, the agent's
// own memory of them does not.
const sessionFor = async (connection: HarnessConnection, ask: TurnAsk, publish: (event: AgentEvent) => void): Promise<string> => {
    const { agent, capabilities, sessions } = connection;
    const kept = ask.sessionId;
    const mcpServers = capabilities.mcpCapabilities?.http === true ? [...ask.mcpServers] : [];
    if (kept !== undefined && sessions.has(kept)) {
        return kept;
    }
    if (kept !== undefined) {
        try {
            // `resume` reattaches without replaying the conversation; `load` replays it as updates, which reach no turn
            // (none is bound yet) and are dropped, the rows being this side's own already.
            if (capabilities.sessionCapabilities?.resume != null) {
                const resumed = await agent.request(methods.agent.session.resume, { sessionId: kept, cwd: ask.cwd, mcpServers });
                recordModes(connection.modes, kept, resumed.modes);
                recordOptions(connection, kept, resumed.configOptions);
                sessions.add(kept);
                connection.usage.opened(kept, `restored`);
                return kept;
            }
            if (capabilities.loadSession === true) {
                const loaded = await agent.request(methods.agent.session.load, { sessionId: kept, cwd: ask.cwd, mcpServers });
                recordModes(connection.modes, kept, loaded.modes);
                recordOptions(connection, kept, loaded.configOptions);
                sessions.add(kept);
                connection.usage.opened(kept, `restored`);
                return kept;
            }
        } catch (error) {
            if (!(error instanceof RequestError) || !sessionMissing(error)) {
                throw error;
            }
        }
        publish({
            kind: `agent_notice`,
            level: `warning`,
            text: `The agent no longer has this conversation's session, so it starts this turn without its memory of the earlier ones.`,
        });
    }
    const opened = await agent.request(methods.agent.session.new, { cwd: ask.cwd, mcpServers });
    recordModes(connection.modes, opened.sessionId, opened.modes);
    recordOptions(connection, opened.sessionId, opened.configOptions);
    sessions.add(opened.sessionId);
    connection.usage.opened(opened.sessionId, `new`);
    return opened.sessionId;
};

// The turn's model and effort, where the agent offers the choice and the one asked for is among them. One it does not
// offer is left as the agent has it: the picker lists the agent's own choices, so this is a model it since withdrew.
const settleOptions = async (connection: HarnessConnection, sessionId: string, ask: TurnAsk): Promise<string | undefined> => {
    const set = async (configId: string, value: string): Promise<void> => {
        const answered = await connection.agent.request(methods.agent.session.setConfigOption, { sessionId, configId, value });
        recordOptions(connection, sessionId, answered.configOptions);
    };
    const models = connection.models.get(sessionId);
    const wanted = models === undefined || ask.model === undefined ? undefined : offeredChoice(models, ask.model);
    if (models !== undefined && wanted !== undefined && wanted !== models.current) {
        await set(models.configId, wanted);
    }
    const thoughts = connection.thoughts.get(sessionId);
    const depth = thoughts === undefined || ask.effort === undefined ? undefined : thoughtFor(thoughts, ask.effort);
    if (thoughts !== undefined && depth !== undefined && depth !== thoughts.current) {
        await set(thoughts.configId, depth);
    }
    return connection.models.get(sessionId)?.current ?? ask.model;
};

// Puts the session in the first of the posture's modes the agent takes: one it refuses gives way to the next.
const settleMode = async (connection: HarnessConnection, sessionId: string, permissionMode: PermissionMode | undefined): Promise<void> => {
    const modes = connection.modes.get(sessionId);
    if (modes === undefined) {
        return;
    }
    const targets = hostModesFor(modes, permissionMode);
    for (const [index, modeId] of targets.entries()) {
        if (modeId === modes.current) {
            return;
        }
        try {
            await connection.agent.request(methods.agent.session.setMode, { sessionId, modeId });
            noteMode(connection.modes, sessionId, modeId);
            return;
        } catch (error) {
            if (!(error instanceof RequestError) || index === targets.length - 1) {
                throw error;
            }
        }
    }
};

const promptBlocks = (platform: NodeJS.Platform, prompt: string, attachments: readonly string[]): ContentBlock[] => [
    { type: `text`, text: prompt },
    ...attachments.map(
        (path): ContentBlock => ({
            type: `resource_link`,
            uri: platform === process.platform ? pathToFileURL(path).href : `file://${path}`,
            name: path.split(/[\\/]/).at(-1) ?? path,
        }),
    ),
];

// What a refusal carries beside its headline: the protocol's own errors say "Internal error" and put the agent's words
// in `data`.
const RefusalDataSchema = z.union([z.string().min(1), z.looseObject({ details: z.string().min(1) }).transform((data) => data.details), z.looseObject({ message: z.string().min(1) }).transform((data) => data.message)]);
const wordsOf = (error: unknown): string => {
    const said = errorMessage(error);
    const more = error instanceof RequestError ? RefusalDataSchema.safeParse(error.data) : undefined;
    return more?.success === true && more.data !== said ? `${said}: ${more.data}` : said;
};

const failureWords = (said: string, connection: HarnessConnection): string => {
    const tail = connection.alive() ? `` : connection.stderrTail().trim().split(`\n`).slice(-3).join(`\n`);
    return tail === `` ? said : `${said}\n${tail}`;
};

// Words said into a running turn, by the extension Claude Code's adapter names in its answer to `initialize`
// (connection.ts `steers`). `promptRequired` hands the words back when the turn ended first, so they start the next one.
const STEER = `_session/steering`;
const SteeredSchema = z.object({ outcome: z.string() });

type Publish = Run[`publish`];

// Two things an agent says with a call between them are two paragraphs, not one sentence run into the next.
const inParagraphs = (run: Run): Publish => {
    const owed = proseBlocks();
    return (event) => {
        const closing = owed(event);
        if (closing !== undefined) {
            run.publish(closing);
        }
        run.publish(event);
    };
};

// The turn an agent refused, or could not go on with, said as its last frame.
const refused = (error: unknown, connection: HarnessConnection, sessionId: string | undefined, publish: Publish): TurnOutcome => {
    if (error instanceof RequestError && needsSignIn(error)) {
        publish({ kind: `error`, code: `acp-auth-required`, own: true, message: `This agent isn't signed in on this computer yet.` });
        return { sessionId, ending: `failed`, signIn: true };
    }
    publish({ kind: `error`, message: failureWords(wordsOf(error), connection) });
    return { sessionId, ending: `failed` };
};

// How much a running turn asks, read each time since the reader and the agent both move it.
interface TurnPosture {
    readonly inPlanMode: () => boolean;
    readonly allowsAll: () => boolean;
    // Says it where it changed: what the pill reads while the turn runs. The agent moves it too (it starts to plan by
    // itself, or a plan was approved).
    readonly tell: () => void;
}

const postureOf = (connection: HarnessConnection, sessionId: string, ask: TurnAsk, publish: Publish): TurnPosture => {
    const inPlanMode = (): boolean => {
        const modes = connection.modes.get(sessionId);
        return modes !== undefined && planModeOf(modes) === modes.current;
    };
    // An agent with no planning mode of its own was asked to plan and could do the work instead: this turn asks about
    // every call, whatever the conversation allows.
    const unplanned = ask.plans && !inPlanMode();
    const allowsAll = (): boolean => !unplanned && ask.allowsAll();
    let told: PermissionMode | undefined;
    return {
        inPlanMode,
        allowsAll,
        tell: () => {
            const mode = inPlanMode() ? `plan` : allowsAll() ? `bypassPermissions` : `default`;
            if (mode !== told) {
                told = mode;
                publish({ kind: `mode`, mode });
            }
        },
    };
};

const reachOf = (connection: HarnessConnection, sessionId: string, ask: TurnAsk, publish: Publish, posture: TurnPosture, over: () => boolean): TurnReach => ({
    steer: async (prompt, attachments) => {
        if (!connection.steers || over() || ask.signal.aborted) {
            return false;
        }
        const answered = await connection.agent.request(STEER, {
            sessionId,
            prompt: promptBlocks(ask.platform, prompt, attachments),
            _meta: { steering: { idleBehavior: `promptRequired` } },
        });
        return SteeredSchema.safeParse(answered).data?.outcome === `injected`;
    },
    repose: () => {
        posture.tell();
        if (over() || posture.inPlanMode()) {
            return;
        }
        settleMode(connection, sessionId, posture.allowsAll() ? `bypassPermissions` : `default`).catch(() => {
            // Going without asking needs no mode of the agent's (asks.ts answers for the reader). Asking again does:
            // an agent left running without asking is not going to be asked for anything by this turn.
            if (!posture.allowsAll()) {
                publish({ kind: `agent_notice`, level: `warning`, text: `The agent could not be set back to asking while it runs. It asks again from your next message.` });
            }
        });
    },
});

// The prompt sent and answered; undefined when the agent was told to stop and never settled it.
const prompted = async (connection: HarnessConnection, sessionId: string, ask: TurnAsk): Promise<PromptResponse | undefined> => {
    const answer = connection.agent.request(methods.agent.session.prompt, { sessionId, prompt: promptBlocks(ask.platform, ask.prompt, ask.attachments) });
    const stopped = new Promise<undefined>((resolve) => {
        ask.signal.addEventListener(`abort`, () => void sleep(STOP_GRACE_MS, { unref: true }).then(() => resolve(undefined)), { once: true });
    });
    const response = await Promise.race([answer, stopped]);
    if (response === undefined) {
        // Its process is every conversation's on this harness, so it is left running and only this session's turn is let go.
        // the abandoned prompt's own ending, whenever it comes, is nobody's to read.
        void answer.catch(() => undefined);
    }
    return response;
};

/** Runs one turn to its end, publishing every frame into `run`. Never throws: a failure is the turn's last frame. */
export const runTurn = async (connection: HarnessConnection, ask: TurnAsk, run: Run): Promise<TurnOutcome> => {
    const publish = inParagraphs(run);
    let opened = ask.sessionId;
    try {
        opened = await Promise.race([
            sessionFor(connection, ask, publish),
            sleep(SESSION_TIMEOUT_MS, { unref: true }).then((): never => {
                throw new Error(`The agent did not open a session within a minute.`);
            }),
        ]);
        ask.onSession(opened);
        publish({ kind: `session`, sessionId: opened });
        const model = await settleOptions(connection, opened, ask);
        await settleMode(connection, opened, ask.plans ? `plan` : ask.allowsAll() ? `bypassPermissions` : `default`);
        if (model !== undefined) {
            publish({ kind: `init`, model });
        }
    } catch (error) {
        return refused(error, connection, opened, publish);
    }
    const sessionId = opened;
    const posture = postureOf(connection, sessionId, ask, publish);
    let over = false;
    let planKept = false;
    const scope: AskScope = {
        publish,
        park: run.park,
        cwd: ask.cwd,
        signal: ask.signal,
        mintId: ask.mintId,
        allowsAll: posture.allowsAll,
        allowAll: ask.allowAll,
        say: ask.say,
        planKept: () => {
            planKept = true;
        },
    };
    const calls = new Map();
    const nextMessage = messageBlocks();
    const unbind = connection.bindTurn(sessionId, {
        onUpdate: ({ update }) => {
            noteCall(calls, update);
            if (update.sessionUpdate === `current_mode_update`) {
                posture.tell();
            }
            // Paths are read against the folder as its own place names it (a distro's are POSIX while this process is
            // Windows'), which the shared reading tells from the folder's shape.
            const event = sessionUpdateEvent(update, ask.cwd);
            const closing = nextMessage(update);
            if (closing !== undefined) {
                publish(closing);
            }
            if (event !== undefined) {
                publish(event);
            }
        },
        permission: askPermission(scope, calls),
        elicit: askForm(scope),
    });
    posture.tell();
    ask.onReach(reachOf(connection, sessionId, ask, publish, posture, () => over));
    // The cancel is a notice: the prompt settles when the agent has stopped, or the grace (`prompted`) gives up on it.
    const cancel = (): void => {
        // a cancel refused is a turn already over; the grace ends the wait either way.
        void connection.agent.notify(methods.agent.session.cancel, { sessionId }).catch(() => undefined);
    };
    ask.signal.addEventListener(`abort`, cancel, { once: true });
    if (ask.signal.aborted) {
        cancel();
    }
    // What the turn used, said however it ends: the model calls of a prompt that failed or was stopped were paid for too.
    const publishUsage = (response: PromptResponse | undefined): void => {
        const used = connection.usage.taken(sessionId, response);
        if (used !== undefined) {
            publish(used);
        }
    };
    try {
        const response = await prompted(connection, sessionId, ask);
        publishUsage(response);
        if (response === undefined) {
            return { sessionId, ending: `stopped` };
        }
        // An agent whose plan was sent back may end its turn there and then, as its own prompt does in a terminal.
        const cut = ask.signal.aborted || (response.stopReason === `cancelled` && !planKept);
        return { sessionId, ending: cut ? `stopped` : `settled` };
    } catch (error) {
        publishUsage(undefined);
        return ask.signal.aborted ? { sessionId, ending: `stopped` } : refused(error, connection, sessionId, publish);
    } finally {
        over = true;
        ask.signal.removeEventListener(`abort`, cancel);
        unbind();
    }
};
