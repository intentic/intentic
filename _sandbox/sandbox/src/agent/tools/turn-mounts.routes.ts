import { z } from "zod";
import { overHookReach, type ToolOutput } from "../../guard/mcp-output.js";
import type { Context } from "hono";
import type { AppEnv } from "../../app-env.js";
import { bearerFrom } from "../../auth/auth.js";
import { opt } from "../../opt.js";
import { forwardedIn, listedIn } from "./dialect/listing-dialect.js";
import { answeredAtOnce, createResumableCalls, type RpcPayload } from "./answering/resumable-calls.js";
import type { MountReach, MountTarget, RpcMessage, TurnHold, TurnHolding, TurnMounts } from "./turn-mounts.js";

// The one door every daemon-hosted MCP server is reached through, `ALL /mcp/<name>`: the bearer names one live turn (and
// its conversation), that turn's lease maps the name to a target, and the target's endpoint answers. Streamable HTTP, answered as plain
// JSON: nothing a daemon-hosted server says is server-initiated, so there is no stream to open; only a call that outlasts
// what its client gives one exchange goes out as a stream the client picks up again (answering/resumable-calls.ts). An extension endpoint that
// speaks the transport itself (a backend path, a process's port) and a remote server the owner connected are the
// exceptions, forwarded whole (the remote one with its calls' references resolved and its answers masked on the way).
// Whatever answers, a `tools/list` leaves in the dialect the turn's lease names (dialect/listing-dialect.ts): a turn on a local
// model's server is shown schemas that server's grammar converter reads.

// Who a request is for, handed to the endpoint along with the target: the conversation comes from the bearer, never from
// anything the request says about itself.
export interface MountCall {
    readonly name: string;
    readonly conversationId: string | undefined;
    // A client that hung up takes its in-flight call with it: the HTTP request's own, or that of a call carried over several
    // requests (answering/resumable-calls.ts).
    readonly signal: AbortSignal;
    // The longest the turn's MCP client waits on one call, when its runtime cannot be told longer (LeaseOptions).
    readonly clientCeilingMs?: number;
    // The turn's watchdog hold, for an endpoint that forwards the exchange whole and may wait on a person on the way (a
    // remote server's call whose secret reference asks first, mcp-remote.ts).
    readonly hold?: TurnHold;
    // (2026-11-26) What the calling turn holds, for an endpoint that tells a call its turn's grants (an extension's
    // tools, extensions/turn/tool-grants.ts).
    readonly turn?: TurnHolding;
}

type TargetOf<K extends MountTarget["kind"]> = Extract<MountTarget, { readonly kind: K }>;

// One JSON-RPC message in, its answer out; undefined for a notification, which expects none.
export type RpcEndpoint<T> = (target: T, message: RpcMessage, call: MountCall) => Promise<RpcMessage | undefined>;

export interface MountEndpoints {
    readonly browser: RpcEndpoint<TargetOf<"browser">>;
    readonly daemon: RpcEndpoint<TargetOf<"daemon">>;
    readonly device: RpcEndpoint<TargetOf<"device">>;
    readonly devices: RpcEndpoint<TargetOf<"devices">>;
    readonly webext: RpcEndpoint<TargetOf<"webext">>;
    readonly phone: RpcEndpoint<TargetOf<"phone">>;
    readonly tools: RpcEndpoint<TargetOf<"tools">>;
    // The inbox of findings, which answers the handshake itself and calls each source through `tools` (inbox-mcp.ts).
    readonly inbox: RpcEndpoint<TargetOf<"inbox">>;
    // The whole exchange, forwarded to the backend host or the process (extension-mcp.ts).
    readonly extension: (target: TargetOf<"extension">, c: Context<AppEnv>, call: MountCall) => Promise<Response>;
    // The whole exchange, forwarded to an MCP card's server with its credential (capabilities/mcp-oauth/mcp-remote.ts).
    readonly remote: (target: TargetOf<"remote">, c: Context<AppEnv>, call: MountCall) => Promise<Response>;
}

// A daemon tool server answers in this process, with the request's own signal: nothing to reach but the object itself.
export const daemonEndpoint: RpcEndpoint<TargetOf<"daemon">> = (target, message, call) => target.server.handle(message, call.signal);

// The endpoint that answers a resolved target's messages, chosen by the target's kind alone.
const rpcOf = (endpoints: MountEndpoints, target: Exclude<MountTarget, TargetOf<"extension" | "remote">>, call: MountCall) => {
    switch (target.kind) {
        case "browser":
            return (message: RpcMessage) => endpoints.browser(target, message, call);
        case "daemon":
            return (message: RpcMessage) => endpoints.daemon(target, message, call);
        case "device":
            return (message: RpcMessage) => endpoints.device(target, message, call);
        case "devices":
            return (message: RpcMessage) => endpoints.devices(target, message, call);
        case "webext":
            return (message: RpcMessage) => endpoints.webext(target, message, call);
        case "phone":
            return (message: RpcMessage) => endpoints.phone(target, message, call);
        case "tools":
            return (message: RpcMessage) => endpoints.tools(target, message, call);
        case "inbox":
            return (message: RpcMessage) => endpoints.inbox(target, message, call);
    }
};

// The Streamable HTTP edge every JSON-RPC endpoint shares: GET (the optional server-to-client stream) is refused, since
// nothing is server-initiated; DELETE ends the client's session, not the turn, so a resumed client reconnects to the
// same mount; a POST carries one message or a batch, and a notification is answered 202 (`respond`).
const answerRpc = async (c: Context<AppEnv>, respond: (payload: RpcPayload) => Promise<Response>): Promise<Response> => {
    if (c.req.method === "GET") {
        return c.json({ error: "this endpoint has no server-initiated stream" }, 405);
    }
    if (c.req.method === "DELETE") {
        return c.body(null, 204);
    }
    if (c.req.method !== "POST") {
        return c.json({ error: `${c.req.method} is not part of the MCP transport` }, 405);
    }
    // allow(silent-catch): a body that is not JSON is answered as the JSON-RPC parse error just below
    const payload = (await c.req.json().catch(() => undefined)) as RpcMessage | RpcMessage[] | null | undefined;
    if (payload === undefined || payload === null || typeof payload !== "object") {
        return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "invalid json" } }, 400);
    }
    return respond(payload);
};

// Each message of what was posted, answered: a batch as a batch, without the notifications.
const answersTo = async (payload: RpcPayload, handle: (message: RpcMessage) => Promise<RpcMessage | undefined>): Promise<RpcPayload | undefined> =>
    // SAFETY: Array.isArray does not narrow a readonly array out of the union; what is not one is the single message.
    Array.isArray(payload)
        ? (await Promise.all(payload.map((message: RpcMessage) => handle(message)))).filter((answer): answer is RpcMessage => answer !== undefined)
        : handle(payload as RpcMessage);

const ToolCallSchema = z.object({ name: z.string() });

// Whether this door cleans a call's result. Daemon servers already pass through sealedDoor's cleaning. A Claude turn
// cleans in its PostToolUse hook, which a result over the CLI's own cap never reaches whole (mcp-output.ts
// MCP_RESULT_CHARS): that one is cut here, and the hook leaves what this cut alone.
const cleansHere = (target: MountTarget, reach: { readonly cleanOutput?: false; readonly resultChars?: number }, result: ToolOutput): boolean =>
    target.kind !== "daemon" && (reach.cleanOutput !== false || overHookReach(result, reach.resultChars));

// A forwarded tools/call holds the turn's watchdog while it runs: the turn is waiting on the daemon and what it reaches
// (a device's command, a browser's nine-minute wait_for), not on its vendor, and a loop's 120 s silence limit
// (runtimes/decorators/turn-watchdog.ts) ended such turns mid-call. The turn's hard cap still bounds them. Most daemon
// servers hold it too (daemon-servers.ts heldDoor), for the loop that serves them itself: holds nest. A contact's server
// is a daemon target that does not, and was left unheld here until 2026-12-23.
const held =
    (handle: (message: RpcMessage) => Promise<RpcMessage | undefined>, hold: TurnHold | undefined) =>
    async (message: RpcMessage): Promise<RpcMessage | undefined> => {
        if (hold === undefined || message.method !== "tools/call") {
            return await handle(message);
        }
        const release = hold();
        try {
            return await handle(message);
        } finally {
            release();
        }
    };

type ListingObserver = (entry: {
    readonly server: string;
    readonly kind: MountTarget["kind"];
    readonly conversationId: string | undefined;
    readonly result: unknown;
}) => void;

// Hands a tools/list answer to the door's observer, the one message it is told about.
const noteListing = (
    listed: ListingObserver | undefined,
    message: RpcMessage,
    answered: RpcMessage | undefined,
    entry: Omit<Parameters<ListingObserver>[0], "result">,
): void => {
    if (listed !== undefined && message.method === "tools/list" && answered?.result !== undefined) {
        listed({ ...entry, result: answered.result });
    }
};

// `resultChars`: the turn's own ceiling on one result, where its lease names one (LeaseOptions).
type CleanResult = (tool: string, result: ToolOutput, conversationId: string | undefined, resultChars: number | undefined) => Promise<ToolOutput>;
type MaskResult = (result: ToolOutput) => Promise<ToolOutput>;

// An answer as it leaves the door: noted for the record as the turn was shown it, and a tool's result masked and cleaned.
// Transport messages and notifications are untouched.
const leaving = async (
    message: RpcMessage,
    answered: RpcMessage | undefined,
    { name, reach }: { readonly name: string; readonly reach: Extract<MountReach, { readonly target: MountTarget }> },
    {
        clean,
        mask,
        listed,
    }: { readonly clean: CleanResult | undefined; readonly mask: MaskResult | undefined; readonly listed: ListingObserver | undefined },
): Promise<RpcMessage | undefined> => {
    const { target, conversationId, resultChars } = reach;
    noteListing(listed, message, answered, { server: name, kind: target.kind, conversationId });
    const toolCall = message.method === "tools/call" ? ToolCallSchema.safeParse(message.params) : undefined;
    if (toolCall?.success !== true || answered?.result === undefined) {
        return answered;
    }
    const masked = mask === undefined ? answered.result : await mask(answered.result);
    const answer = masked === answered.result ? answered : { ...answered, result: masked };
    if (clean === undefined || !cleansHere(target, reach, masked)) {
        return answer;
    }
    const result = await clean(`mcp__${name}__${toolCall.data.name}`, masked, conversationId, resultChars);
    return result === masked ? answer : { ...answer, result };
};

export const createTurnMountRoute =
    (
        mounts: Pick<TurnMounts, "resolve">,
        endpoints: MountEndpoints,
        clean?: CleanResult,
        // Every stored secret's value masked to its reference in what a tool answered, for every target and every
        // runtime: the one place every mounted call's result passes. Claude's PostToolUse hook also masks; masking twice
        // finds nothing the second time. Until 2026-10-25 only Claude, Pi and Cursor masked, so a script the code server
        // ran printed a resolved secret straight to a Codex, OpenCode, ACP or Muse model.
        mask?: MaskResult,
        // Told each tools/list answer a mounted server gave, so what its definitions cost a turn's context is on record
        // (logs/tool-schemas-log.ts). Extension endpoints that speak the transport themselves and remote servers are
        // forwarded whole and not read here.
        listed?: ListingObserver,
        resumable = createResumableCalls(),
    ) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const name = c.req.param("mount") ?? "";
        const bearer = bearerFrom(c.req.header("authorization"));
        const reach = mounts.resolve(bearer, name);
        if ("refused" in reach) {
            return reach.refused === "unknown"
                ? c.json({ error: "unauthorized" }, 401)
                : // Whatever the path names, a bearer reaches only what its own turn mounted, and nothing once it ends.
                  c.json({ error: `"${name}" is not a server this turn mounted` }, 403);
        }
        const call: MountCall = {
            name,
            conversationId: reach.conversationId,
            signal: c.req.raw.signal,
            ...opt("clientCeilingMs", reach.clientCeilingMs),
            ...opt("turn", reach.turn),
        };
        const { target } = reach;
        if (target.kind === "extension") {
            return forwardedIn(reach.schemaDialect, c.req.method, await endpoints.extension(target, c, call));
        }
        if (target.kind === "remote") {
            return forwardedIn(reach.schemaDialect, c.req.method, await endpoints.remote(target, c, { ...call, ...opt("hold", reach.hold) }));
        }
        // `signal`: the call's, which outlives a request the door ended for a client that comes back.
        const answering =
            (signal: AbortSignal) =>
            async (message: RpcMessage): Promise<RpcMessage | undefined> => {
                const handle = held(rpcOf(endpoints, target, { ...call, signal }), reach.hold);
                // In the turn's dialect before anything else reads it, so what is recorded is what the turn was shown.
                const answered = listedIn(reach.schemaDialect, message, await handle(message));
                return leaving(message, answered, { name, reach }, { clean, mask, listed });
            };
        const { exchangeLimitMs } = reach;
        if (exchangeLimitMs === undefined || bearer === undefined) {
            return answerRpc(c, async (payload) => answeredAtOnce(c, await answersTo(payload, answering(call.signal))));
        }
        const owner = { mount: name, bearer };
        const resumed = c.req.method === "GET" ? resumable.resume(c, c.req.header("last-event-id"), owner, exchangeLimitMs) : undefined;
        return (
            resumed ??
            answerRpc(c, (payload) => resumable.answer(c, payload, (signal) => answersTo(payload, answering(signal)), owner, exchangeLimitMs))
        );
    };
