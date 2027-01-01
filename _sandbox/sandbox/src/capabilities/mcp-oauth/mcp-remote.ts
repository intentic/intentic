import { patientFetch } from "@intentic/base/patient-fetch";
import type { Context } from "hono";
import type { AppEnv } from "../../app-env.js";
import type { MountCall } from "../../agent/tools/turn-mounts.routes.js";
import { readBoundedBytes } from "../../http/bounded-body.js";
import { forwardHeaders, REQUEST_REFRAMED, RESPONSE_REFRAMED } from "../../http/forward-headers.js";
import type { CapabilitiesStore } from "../capabilities-store.js";
import { createOpenCalls, credentialPrint, type OpenCall, type OpenCalls } from "../credentials/open-calls.js";
import type { BearerOf } from "./mcp-renewal.js";
import { REMOTE_SILENCE_MS } from "./mcp-call-deadline.js";
import { answeredYesOrNo, askedYesOrNo, type AskingSession, createAskingSessions } from "./mcp-person-asks.js";
import { mcpSessionOf } from "./mcp-session.js";
import { type CalledTool, failedCall, silentAnswers, type WaitedCall, waitedAnswer, wentSilent } from "./mcp-waited-answer.js";
import { changedAnswer } from "../../http/rpc-answers.js";
import { isList, isRecord, isText, type Json, parseJson, patch } from "../../privacy/gateway/protocols/walk.js";
import { resolveCallSecrets, type SecretAccess } from "../../secrets/secret-access.js";
import { hasSecretReferences } from "../../secrets/secret-registry.js";

// An MCP server the owner connected (an mcp-kind card), reached by the agent through the turn's MCP door (`/mcp/<name>`,
// turn-mounts.routes.ts) rather than at its own address: the agent holds only the turn's bearer, and every request is
// forwarded to the server with the card's credential attached here: a pasted token as it is, a sign-in's access token
// renewed when it is about to lapse. A token the server refuses anyway is renewed once and the request sent again, so a
// turn longer than an access token's life never sees it lapse. The door carries a bounded number of calls at once
// (open-calls.ts: a GET's event stream in its own pool), holds a request body to MCP_BODY_MAX, and cuts an open call or
// stream once its connection is removed, signed in again as someone else or pasted over, or the conversation's reach no
// longer covers it.
//
// A tool call may run for as long as its server keeps talking (mcp-call-deadline.ts): it goes out with no limit but the
// door's on silence, and is answered in words when that passes, as the last event of a stream that had begun
// (mcp-waited-answer.ts). It holds the turn's watchdog from its first gate to the end of its answer, as every other
// forwarded call does (turn-mounts.routes.ts held), or a loop's two minutes of silence would end the turn first. A server
// that asks the person something in the middle of a call is waited on for as long as they take (mcp-person-asks.ts).
//
// It is also where a `{{secret:…}}` reference in a tool call's arguments becomes its value, the one place every
// runtime's call to the server passes (resolveCallSecrets): gated like a request to the server's host, so a secret whose
// host guard lists that host goes unasked, one whose guard does not asks a person, and one whose guard is off goes, as
// it would if typed into a page there. Every message the server answers with is masked back on its way to the agent,
// JSON or event stream alike, so a value the server echoes reaches no runtime's model. 2026-11-25 (issue #57): chosen
// over resolving references in every MCP tool's arguments, since only a server that is itself the destination gives
// the host guard something to check; the daemon's own servers (browsers, devices, subagents) pass a value on to places
// their arguments name, and `type_secret` is the way into those.

export interface RemoteDeps {
    readonly capabilities: Pick<CapabilitiesStore, "get">;
    readonly bearer: BearerOf;
    readonly fetch?: typeof fetch;
    // The secret seam a call's references resolve through, bound to the conversation the turn's bearer names and to
    // the call's own signal; absent forwards a reference as the text it is.
    readonly secrets?: (conversationId: string | undefined, signal: AbortSignal) => SecretAccess;
    // One message the server sent, every stored secret's value in it masked to its reference; absent forwards answers
    // as they came.
    readonly mask?: (message: Json) => Promise<Json>;
    // Whether the conversation may still spend this capability (credential-reach.ts); absent, nobody is limited.
    readonly reaches?: (conversationId: string | undefined, capability: string) => Promise<boolean>;
    readonly openCalls?: OpenCalls;
    // How long a tool call's server may say nothing; REMOTE_SILENCE_MS unless a suite says less.
    readonly silenceMs?: number;
}

// A JSON-RPC message or batch, held whole since a refused one is sent again; far past any real one.
export const MCP_BODY_MAX = 8 * 1024 * 1024;

// Which connection a call speaks as: the server's address and who signed in, not the access token itself, which a
// renewal replaces without the credential changing hands.
const printOf = (config: { readonly url: string; readonly token?: string | undefined }): string => {
    const session = mcpSessionOf(config.token);
    return session === undefined
        ? credentialPrint([config.url, config.token?.trim()])
        : credentialPrint([config.url, session.issuer, session.clientId, session.account, session.resource]);
};

// Why an open call may no longer run, or undefined while it may.
const staleness =
    (deps: RemoteDeps) =>
    async (call: OpenCall): Promise<string | undefined> => {
        const card = await deps.capabilities.get(call.subject);
        if (card?.kind !== "mcp") {
            return "this connection was removed";
        }
        if (printOf(card.config) !== call.print) {
            return "this connection was signed in again or given another token";
        }
        if (deps.reaches !== undefined && !(await deps.reaches(call.conversationId, call.subject))) {
            return "this conversation may no longer use this connection";
        }
        return undefined;
    };

// What the agent's client sent that is the door's, not the server's: the turn's bearer and anything describing the hop.
const DROPPED = [...REQUEST_REFRAMED, "authorization", "cookie"];

const refusal = (c: Context<AppEnv>, name: string, said: string, status: 401 | 403 | 404 | 413 | 429): Response =>
    c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: `${name}: ${said}` } }, status);

type RemoteTarget = { readonly kind: "remote"; readonly capability: string };

export const createMcpRemoteEndpoint = (deps: RemoteDeps) => {
    const openCalls = deps.openCalls ?? createOpenCalls();
    const asking = createAskingSessions();
    const stale = staleness(deps);
    openCalls.watch(stale);
    return async (target: RemoteTarget, c: Context<AppEnv>, call: MountCall): Promise<Response> => {
        const card = await deps.capabilities.get(target.capability);
        if (card?.kind !== "mcp") {
            return refusal(c, call.name, "this connection was removed", 404);
        }
        const opening: OpenCall = {
            subject: target.capability,
            conversationId: call.conversationId,
            pool: c.req.method === "GET" ? "stream" : "call",
            print: printOf(card.config),
        };
        // What the call holds until its answer is read to the end, cancelled or cut.
        const held: (() => void)[] = [];
        const admitted = openCalls.admit(opening, call.signal, () => {
            for (const letGo of held) {
                letGo();
            }
        });
        if (admitted === undefined) {
            const what = opening.pool === "stream" ? "event streams" : "calls";
            return refusal(c, call.name, `too many ${what} to this sandbox's MCP servers are open at once; wait for one to finish`, 429);
        }
        try {
            const untilEnded = (letGo: () => void): void => void held.push(letGo);
            const session = asking(JSON.stringify([call.conversationId, target.capability, c.req.header("mcp-session-id")]));
            const answer = await forward(deps, target, card.config.url, c, { ...call, signal: admitted.signal, untilEnded, session }, stale, opening);
            return admitted.hold(answer);
        } catch (error) {
            admitted.release();
            throw error;
        }
    };
};

// `untilEnded` takes what to let go of once the answer has been read to its end, or will not be; `session` is the client's
// with this server.
type ForwardedCall = MountCall & { readonly untilEnded: (letGo: () => void) => void; readonly session: AskingSession };

const forward = async (
    deps: RemoteDeps,
    target: RemoteTarget,
    url: string,
    c: Context<AppEnv>,
    call: ForwardedCall,
    stale: (call: OpenCall) => Promise<string | undefined>,
    opening: OpenCall,
): Promise<Response> => {
    const out = await stale(opening);
    if (out !== undefined) {
        return refusal(c, call.name, out, 403);
    }
    const first = await deps.bearer(target.capability);
    if ("signIn" in first) {
        return refusal(c, call.name, first.signIn, 401);
    }
    // Held in memory, since a refused request is sent again; a JSON-RPC message is small, and one past the cap is
    // refused before more of it is read.
    let body: Uint8Array<ArrayBuffer> | null = null;
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
        const read = await readBoundedBytes(c.req.raw, MCP_BODY_MAX);
        if (read.kind !== "ok") {
            return refusal(c, call.name, `a request body is at most ${String(MCP_BODY_MAX / 1024 / 1024)} MiB`, 413);
        }
        body = answeredYesOrNo(new Uint8Array(read.value));
        call.session.answered(body);
    }
    const calls = body === null ? [] : toolCallsIn(body);
    // A tool call is the one kind of request the turn waits on for long.
    const release = calls.length === 0 ? undefined : call.hold?.();
    if (release !== undefined) {
        call.untilEnded(release);
    }
    if (body !== null && deps.secrets !== undefined) {
        const prepared = await resolvedBody(deps.secrets, target, url, body, call);
        if ("refused" in prepared) {
            return c.json(prepared.refused);
        }
        body = prepared.body;
    }
    // Counted from here, past the gates: a card may have waited on a person for longer than any server is given.
    const silenceMs = deps.silenceMs ?? REMOTE_SILENCE_MS;
    const silence = calls.length === 0 ? undefined : call.session.silenceLimit(silenceMs);
    if (silence !== undefined) {
        call.untilEnded(silence.stop);
    }
    const waited: WaitedCall | undefined = silence === undefined ? undefined : { server: call.name, calls, silence, silenceMs, signal: call.signal };
    const signal = silence === undefined ? call.signal : AbortSignal.any([call.signal, silence.signal]);
    const send = (bearer: string | undefined): Promise<Response> => {
        const headers = forwardHeaders(c.req.raw.headers, DROPPED);
        if (bearer !== undefined) {
            headers.set("authorization", `Bearer ${bearer}`);
        }
        const { method } = c.req;
        // Redirects are the client's to follow: following one here would carry the bearer to wherever it points.
        return deps.fetch === undefined && waited !== undefined
            ? patientFetch(url, { method, headers, body, signal })
            : (deps.fetch ?? fetch)(url, { method, headers, body, redirect: "manual", signal });
    };
    try {
        return await exchanged(deps, target, c, call, first.bearer, send, waited);
    } catch (error) {
        if (waited === undefined || !wentSilent(waited)) {
            throw error;
        }
        const answers = silentAnswers(waited, calls);
        return c.json(answers.length === 1 ? (answers[0] ?? null) : answers);
    }
};

// The exchange with the server itself, sent again once if it refused a bearer that a renewal replaces.
const exchanged = async (
    deps: RemoteDeps,
    target: RemoteTarget,
    c: Context<AppEnv>,
    { name, session }: ForwardedCall,
    bearer: string | undefined,
    send: (bearer: string | undefined) => Promise<Response>,
    waited: WaitedCall | undefined,
): Promise<Response> => {
    let upstream = await send(bearer);
    if (upstream.status === 401) {
        const renewed = await deps.bearer(target.capability, { force: true });
        if ("signIn" in renewed) {
            await upstream.body?.cancel();
            return refusal(c, name, renewed.signIn, 401);
        }
        if (renewed.bearer !== bearer) {
            await upstream.body?.cancel();
            waited?.silence.heard();
            upstream = await send(renewed.bearer);
        }
    }
    const headers = forwardHeaders(upstream.headers, RESPONSE_REFRAMED);
    // Every message of the answer masked, a JSON body whole and an event stream event by event (http/rpc-answers.ts).
    const change = async (message: Json): Promise<Json> => {
        session.sent(message);
        return askedYesOrNo(deps.mask === undefined ? message : await deps.mask(message));
    };
    const body = waited === undefined ? await changedAnswer(upstream, change) : await waitedAnswer(upstream, waited, change);
    return new Response(body, { status: upstream.status, headers });
};

// The tool calls a request carries, each by its id and tool; none for any other message, or a body that is not JSON.
const toolCallsIn = (body: Uint8Array): readonly CalledTool[] => {
    const text = new TextDecoder().decode(body);
    const parsed = text.includes("tools/call") ? parseJson(text) : undefined;
    return (parsed === undefined ? [] : isList(parsed) ? parsed : [parsed]).flatMap((message): CalledTool[] => {
        const params = isRecord(message) && message["method"] === "tools/call" ? message["params"] : undefined;
        return isRecord(message) && isRecord(params) && isText(params["name"]) ? [{ id: message["id"] ?? null, tool: params["name"] }] : [];
    });
};

// One JSON-RPC message, read off a body only through the guards that check its shape.
const toolCallOf = (message: Json): { readonly id: Json; readonly tool: string; readonly args: Json } | undefined => {
    if (!isRecord(message) || message["method"] !== "tools/call") {
        return undefined;
    }
    const params = message["params"];
    if (!isRecord(params) || !isText(params["name"])) {
        return undefined;
    }
    const args = params["arguments"];
    return args === undefined ? undefined : { id: message["id"] ?? null, tool: params["name"], args };
};

const NOT_SENT = "Not sent: another call in the same batch was refused, so none of them went. Make the calls one at a time.";

// The body to forward, every tools/call's references resolved, or the answer to give instead when any was refused: a
// batch goes whole or not at all. A body that is not JSON, or carries no call with a reference, goes as it came.
const resolvedBody = async (
    secretsOf: NonNullable<RemoteDeps["secrets"]>,
    target: RemoteTarget,
    url: string,
    body: Uint8Array<ArrayBuffer>,
    call: ForwardedCall,
): Promise<{ readonly body: Uint8Array<ArrayBuffer> } | { readonly refused: Json }> => {
    const text = new TextDecoder().decode(body);
    if (!hasSecretReferences(text)) {
        return { body };
    }
    const parsed = parseJson(text);
    if (parsed === undefined) {
        return { body };
    }
    const messages = isList(parsed) ? parsed : [parsed];
    const secrets = secretsOf(call.conversationId, call.signal);
    const outcomes: { readonly message: Json; readonly refused?: string }[] = [];
    for (const message of messages) {
        const found = toolCallOf(message);
        if (found === undefined) {
            outcomes.push({ message });
            continue;
        }
        const tool = `mcp__${call.name}__${found.tool}`;
        const resolved = await resolveCallSecrets(found.args, secrets, { kind: "mcp", server: target.capability, url, tool });
        if ("refusal" in resolved) {
            outcomes.push({ message, refused: resolved.refusal });
            continue;
        }
        const params = isRecord(message) ? message["params"] : undefined;
        outcomes.push({
            message: isRecord(message) && isRecord(params) ? patch(message, "params", patch(params, "arguments", resolved.arguments)) : message,
        });
    }
    if (outcomes.some((outcome) => outcome.refused !== undefined)) {
        const answers = outcomes.flatMap(({ message, refused }): Json[] => {
            const id = isRecord(message) ? message["id"] : undefined;
            return id === undefined ? [] : [failedCall(id, refused ?? NOT_SENT)];
        });
        return { refused: isList(parsed) ? answers : (answers[0] ?? null) };
    }
    const forwarded = outcomes.map((outcome) => outcome.message);
    return { body: new TextEncoder().encode(JSON.stringify(isList(parsed) ? forwarded : forwarded[0])) };
};
