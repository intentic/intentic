import type {
    ClientApp,
    CreateElicitationRequest,
    CreateElicitationResponse,
    CreateTerminalRequest,
    RequestPermissionRequest,
    RequestPermissionResponse,
    SessionNotification,
} from "@agentclientprotocol/sdk/unstable";
import { acpSdk } from "./acp-sdk.js";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type AcpDialect, type ChildSession, type DialectFrames, type DialectReader, type Json, placeUpdate, type VendorQuestion } from "@intentic/acp-events/dialects";
import { z } from "zod";
import { refusePermission } from "@intentic/acp-events/answers";
import { decidePermission } from "./acp-permissions.js";
import { recordOptions, type SessionOptions } from "@intentic/acp-events/model";
import { noteMode, type SessionModes } from "@intentic/acp-events/modes";
import type { UsageLedger } from "@intentic/acp-events/usage";
import type { PreparedTerminal } from "./acp-terminal.js";

// How a connection hands each session's traffic to the turn bound to it, kept apart from the process that carries it
// (acp-connection.ts) so the in-process test fixture routes exactly the same way without a spawn.

export interface TurnHooks {
    // One of the session's updates, or, with `child` set, one of a child session the agent opened for a subagent this
    // session spawned (acp-events dialects), read under the spawning call's card.
    readonly onUpdate: (notification: SessionNotification, child?: ChildSession) => void;
    // Frames the agent's dialect read from what it said beyond the protocol. Called with none as well, whenever the
    // dialect read anything, so a turn held open for the agent's own wake-up (`DialectReader.holding`) looks again.
    readonly onFrames?: (events: readonly AgentEvent[]) => void;
    // A question the agent asks through a request of its own (dialect `question`): parks on a question card. Absent,
    // the agent hears nobody answered.
    readonly ask?: (question: VendorQuestion) => Promise<Json>;
    // Can park: the owner's rulebook may hold this call for approval while the agent waits on the response.
    readonly permission: (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>;
    // A form the agent asks a person to fill (elicitation/create): parks on a question card. Absent, the form is
    // declined.
    readonly elicit?: (request: CreateElicitationRequest) => Promise<CreateElicitationResponse>;
    // Turn's tmux session, cwd and first-create signal for terminal requests; absent refuses them.
    readonly terminal?: {
        readonly session: string;
        readonly cwd: string;
        // Aborted when the turn is stopped or given up on, which ends the commands it started (acp-terminal.ts).
        readonly ended: AbortSignal;
        readonly onCreate: () => void;
        // The rulebook's word before the daemon runs a command for the agent: resolves to run it, throws the refusal.
        // The daemon executes terminal/create itself, so this is the one check between the agent and the shell. Resolves
        // to the line the one command runner made of it (acp-terminal.ts acpTerminalShell).
        readonly admit: (request: CreateTerminalRequest) => Promise<PreparedTerminal>;
    };
}

// What a connection knows per session, beyond the turn bound to it, and what the routing reads.
export interface SessionRouting extends SessionOptions {
    readonly turns: Map<string, TurnHooks>;
    readonly abandoned: Set<string>;
    readonly modes: Map<string, SessionModes>;
    readonly usage: UsageLedger;
    // What the agent says beyond the protocol (acp-events dialects): absent, plain ACP, and an extension the agent sends
    // is dropped, or refused as an unknown method, as before.
    readonly dialect?: { readonly speaks: AcpDialect; readonly reader: DialectReader };
    // On a process that outlives the daemon, whose one turn an ask is that names a session no turn is bound to: an agent asks
    // while no daemon is there, and a new one hears it before it has its turn back (acp-held-connection.ts turnAwaited).
    // Undefined once nobody will come. Absent, there is no such ask.
    readonly awaited?: () => Promise<TurnHooks | undefined>;
}

// Every bound turn hears that the dialect read something, with the frames for its own session; what a session used is
// kept for its turn's end, bound or not.
const deliver = (routing: SessionRouting, read: readonly DialectFrames[]): void => {
    for (const { sessionId, used = [] } of read) {
        for (const usage of used) {
            routing.usage.reported(sessionId, usage);
        }
    }
    for (const [sessionId, hooks] of routing.turns) {
        hooks.onFrames?.(read.flatMap((frames) => (frames.sessionId === sessionId ? frames.events : [])));
    }
};

const DECLINED: CreateElicitationResponse = { action: "decline" };

// An elicitation tied to a session; one tied to a request outside any session (an agent's own setup) names none.
const SessionScopeSchema = z.object({ sessionId: z.string() });

// Hands an ask to the turn bound to its session, or to the one that is awaited; `none` where neither is.
const asked = <T>(routing: SessionRouting, sessionId: string, hand: (hooks: TurnHooks) => T | Promise<T>, none: () => T | Promise<T>): T | Promise<T> => {
    const hooks = routing.turns.get(sessionId);
    if (hooks !== undefined) {
        return hand(hooks);
    }
    return routing.awaited === undefined ? none() : routing.awaited().then((later) => (later === undefined ? none() : hand(later)));
};

// The per-session routing every connection shares, the test fixture's included: a session's asks reach the turn bound
// to it. A late permission with no bound turn falls back to the standing auto-allow policy on the warm process, unless the
// session was abandoned mid-turn, and is refused on one that outlives the daemon, where it may come from a turn no daemon
// has yet; a form with no turn to show it on, or scoped to no session, is declined.
export const routeSessions = (app: ClientApp, routing: SessionRouting): ClientApp =>
    app
        // First of every handler: the SDK tries handlers in registration order, awaiting each, while a response settles
        // its request at once. An update the agent sent just before answering the prompt must land before the turn
        // reads the prompt as settled, so it has the fewest hops to go.
        .onNotification(acpSdk().methods.client.session.update, ({ params }) => {
            // Kept here rather than in a turn: an agent may restate its options or mode, or report what it used, between
            // turns, with none bound.
            if (params.update.sessionUpdate === "config_option_update") {
                recordOptions(routing, params.sessionId, params.update.configOptions);
            }
            if (params.update.sessionUpdate === "current_mode_update") {
                noteMode(routing.modes, params.sessionId, params.update.currentModeId);
            }
            if (routing.dialect === undefined) {
                routing.usage.heard(params.sessionId, params.update);
                routing.turns.get(params.sessionId)?.onUpdate(params);
                return;
            }
            const placed = placeUpdate(routing.dialect.reader, params);
            routing.usage.heard(placed.sessionId, params.update, placed.child !== undefined);
            const hooks = routing.turns.get(placed.sessionId);
            hooks?.onUpdate(params, placed.child);
            if (placed.extra.length > 0) {
                hooks?.onFrames?.(placed.extra);
            }
        })
        .onRequest(acpSdk().methods.client.session.requestPermission, ({ params }) =>
            asked(
                routing,
                params.sessionId,
                (hooks) => hooks.permission(params),
                () => (routing.awaited === undefined ? decidePermission(params, "execute", routing.abandoned.has(params.sessionId)) : refusePermission(params)),
            ),
        )
        .onRequest(acpSdk().methods.client.elicitation.create, ({ params }) => {
            const scope = SessionScopeSchema.safeParse(params);
            return scope.success ? asked(routing, scope.data.sessionId, ({ elicit }) => elicit?.(params) ?? DECLINED, () => DECLINED) : DECLINED;
        })
        // What the agent sends beyond the protocol, read by its dialect; without one, or unread, dropped.
        .onNotification("*", ({ method, params }) => {
            // SAFETY: a JSON-RPC message's params arrived as JSON text, so they are JSON.
            const read = routing.dialect?.reader.notification(method, (params ?? null) as Json);
            if (read !== undefined) {
                deliver(routing, read);
            }
        })
        // A request of the agent's own: a question parks on the bound turn's card; anything else is an unknown method,
        // the answer the agent had before this fallback existed.
        .onRequest("*", ({ method, params }) => {
            // SAFETY: a JSON-RPC message's params arrived as JSON text, so they are JSON.
            const question = routing.dialect?.speaks.question?.(method, (params ?? null) as Json);
            if (question === undefined) {
                throw acpSdk().RequestError.methodNotFound(method);
            }
            return asked(routing, question.sessionId, ({ ask }) => ask?.(question) ?? question.cancelled, () => question.cancelled);
        });
