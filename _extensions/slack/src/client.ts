import { errorMessage } from "@intentic/base/errors";
import { SocketModeClient, UnrecoverableSocketModeStartError } from "@slack/socket-mode";
import { WebAPIPlatformError, WebClient } from "@slack/web-api";

// One Web API client per configured Slack app, and how Slack reaches it, alive while the daemon reports an enabled
// listener automation; a module singleton reached by the reconcile loop and the listener. Slack reaches the sandbox one
// of two ways (2026-11-27): Socket Mode's outbound WebSocket, which needs no public URL but is heard only while the
// sandbox runs, or HTTP mode, Slack POSTing to the app's Request URL (http.ts), which a sandbox the platform hosts needs,
// since it sleeps when nobody uses it and a request at its wake URL wakes it. This file adds the pool, the identity
// probe, and an actionable message for a failed start(); which mode a card's app is in is mode.ts's.

// The SDK's client reconnects by itself, but tells nobody when it gives up: a reconnect Slack refuses for good is thrown
// out of the client's own event handler (3.2.1). Every connect goes through `start`, so the refusal is heard here.
class SlackSocket extends SocketModeClient {
    // Whether Slack's events arrive now: Slack said hello on the current socket, and it is still open.
    hearing = false;
    // `hearing` turned.
    onChange: () => void = () => undefined;
    // A connect the client does not try again by itself.
    onRefused: (error: unknown) => void = () => undefined;

    constructor(appToken: string) {
        super({ appToken });
        // A `close` can also be an earlier socket's, which a refresh replaced, so what counts is the current one.
        const look = (): void => {
            const hearing = this.websocket?.isActive() === true;
            if (hearing !== this.hearing) {
                this.hearing = hearing;
                this.onChange();
            }
        };
        this.on("connected", look);
        this.on("close", look);
    }

    // Never rejects: the client reads nothing of what a reconnect answers.
    override async start(): ReturnType<SocketModeClient["start"]> {
        try {
            return await super.start();
        } catch (error) {
            this.onRefused(error);
            return { ok: false };
        }
    }
}

// How Slack reaches one app: its socket, or the signing secret its Request URL's calls are checked against.
export type SlackInbound = { readonly mode: "socket"; readonly socket: SlackSocket } | { readonly mode: "http"; readonly signingSecret: string };

export interface SlackConnection {
    // The Slack card this connection serves (its capability id), which keys it in the pool.
    readonly id: string;
    readonly inbound: SlackInbound;
    readonly web: WebClient;
    // Bot's own user id (from auth.test); how the listener recognizes a mention and ignores its own posts.
    readonly selfUserId: string;
    // (2026-12-28) What the app was granted, as Slack says it with auth.test's answer; undefined where it did not say.
    readonly scopes: readonly string[] | undefined;
    // Whether Slack's events reach the sandbox now; false while the client reconnects. Slack calls a Request URL itself,
    // so there is nothing to lose there.
    readonly hearing: () => boolean;
}

// Keyed by the card's id.
const connections = new Map<string, SlackConnection>();

export const slackConnection = (id: string): SlackConnection | undefined => connections.get(id);
export const slackConnections = (): ReadonlyMap<string, SlackConnection> => connections;

// Fatal: retrying with the same token can never succeed; the caller should pause this token rather than retry. Message
// names the field to fix.
export class FatalSlackError extends Error {}

// What opening a connection is handed: the bot token, and the app-level token or the signing secret its mode needs.
export type SlackOpening = { readonly mode: "socket"; readonly appToken: string } | { readonly mode: "http"; readonly signingSecret: string };

export const openSlackConnection = async (id: string, botToken: string, opening: SlackOpening): Promise<SlackConnection> => {
    const web = new WebClient(botToken);
    const identity = await web.auth.test().catch((error: unknown) => {
        throw authFailure(error, "botToken", "xoxb-");
    });
    const selfUserId = identity.user_id;
    if (selfUserId === undefined) {
        throw new FatalSlackError("Slack accepted the bot token but returned no bot user: reinstall the app to your workspace");
    }
    const inbound: SlackInbound = opening.mode === "http" ? { mode: "http", signingSecret: opening.signingSecret } : { mode: "socket", socket: await openSocket(opening.appToken) };
    const connection: SlackConnection = {
        id,
        inbound,
        web,
        selfUserId,
        scopes: identity.response_metadata?.scopes,
        hearing: () => inbound.mode === "http" || inbound.socket.hearing,
    };
    connections.set(id, connection);
    return connection;
};

// Resolves on `connected`, rejects on a refused handshake; past this point the client reconnects itself, and what becomes
// of it is watchSlackConnection's to tell.
const openSocket = async (appToken: string): Promise<SlackSocket> => {
    const socket = new SlackSocket(appToken);
    try {
        await new Promise<void>((resolve, reject) => {
            socket.onRefused = reject;
            socket.once("connected", () => resolve());
            void socket.start();
        });
    } catch (error) {
        // the refused handshake is the failure to report; closing is only tidying up after it.
        await socket.disconnect().catch(() => undefined);
        throw authFailure(error, "appToken", "xapp-");
    }
    return socket;
};

export interface SlackConnectionNews {
    // The connection stopped hearing Slack, or hears it again.
    readonly onChange: () => void;
    // Slack refused the reconnect for good; fires once, after the connection has already left the pool.
    readonly onLost: (error: Error) => void;
}

// Tells what becomes of an open connection, until the gateway closes it. One in HTTP mode has nothing to tell.
export const watchSlackConnection = (connection: SlackConnection, { onChange, onLost }: SlackConnectionNews): void => {
    if (connection.inbound.mode === "http") {
        return;
    }
    const { socket } = connection.inbound;
    const held = (): boolean => connections.get(connection.id) === connection;
    socket.onChange = () => {
        if (held()) {
            onChange();
        }
    };
    socket.onRefused = (error) => {
        // A refresh Slack refused leaves the socket it was to replace: still heard, and tried again once that one ends.
        if (!held() || socket.hearing) {
            return;
        }
        void closeSlackConnection(connection.id);
        onLost(authFailure(error, "appToken", "xapp-"));
    };
};

export const closeSlackConnection = async (id: string): Promise<void> => {
    const connection = connections.get(id);
    if (connection === undefined) {
        return;
    }
    connections.delete(id);
    if (connection.inbound.mode === "socket") {
        // a socket that will not close cleanly is gone from the pool already, and holds nothing.
        await connection.inbound.socket.disconnect().catch(() => undefined);
    }
};

// The code Slack answered a call with ("already_reacted", "not_allowed"), for a call Slack itself refused. Read off the
// answer rather than the SDK's sentence around it; socket.start() throws the same error for apps.connections.open.
export const slackErrorCode = (error: Error): string | undefined => (error instanceof WebAPIPlatformError ? error.data.error : undefined);

// What Slack answers a credential that only a new one can replace: revoked, expired, or a token of another kind pasted in
// its field. Anything else but `missing_scope` is a transient failure to retry.
const FATAL_CODES = new Set([
    "invalid_auth",
    "not_authed",
    "account_inactive",
    "token_revoked",
    "token_expired",
    "team_disabled",
    "user_removed_from_team",
    "not_allowed_token_type",
]);

// The client gives up on the codes of its own list and asks again forever for any other, so a revoked token was never
// said, and on a first connect held up every card behind it. The codes only the owner can end join that list, which the
// client reads at each refusal (3.2.1); the tests hold it to that.
Object.assign(UnrecoverableSocketModeStartError, Object.fromEntries([...FATAL_CODES, "missing_scope"].map((code) => [code, code])));

export const authFailure = (error: unknown, field: string, prefix: string): Error => {
    const code = error instanceof Error ? slackErrorCode(error) : undefined;
    if (code !== undefined && FATAL_CODES.has(code)) {
        return new FatalSlackError(`Slack rejected the ${field} (${code}): paste a fresh ${prefix} token on the Slack capability`);
    }
    // An app-level token carries its own scope, which reinstalling the app does not give it.
    if (code === "missing_scope" && field === "appToken") {
        return new FatalSlackError(
            `The appToken is missing the connections:write scope (${code}): generate an app-level token with it and paste it on the Slack capability`,
        );
    }
    if (code === "missing_scope") {
        return new FatalSlackError(`The Slack app is missing a required scope: reinstall it with the scopes the capability card lists (${errorMessage(error)})`);
    }
    return error instanceof Error ? error : new Error(errorMessage(error));
};
