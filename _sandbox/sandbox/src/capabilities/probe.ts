import { errorMessage } from "@intentic/base/errors";
import { isRecord } from "@intentic/base/escape";
import type { Capability, CapabilityProbe } from "@intentic/sandbox-contract/schemas/capabilities";
import { parseSseText, sseJson } from "@intentic/sandbox-contract/protocol/sse";
import { versionedBase } from "../endpoints/endpoint-config.js";
import { nodeRequest } from "../system/tls/node-request.js";
import { type OAuthExchange, type OAuthProbeTarget, probeOAuth } from "./probe-oauth.js";
import { contributionFor, type ResolvedContribution } from "./contributions.js";
import { type DatabaseClients, dialProbe, dialTargetOf } from "./probes/probe-dial.js";
import { DATABASE_CLIENTS } from "./probes/probe-databases.js";
import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";
import { mcpBearerOf } from "./mcp-oauth/mcp-session.js";

// Checks whether a entry's settings actually reach the service, turning a generic failure into a specific reason. A cli
// entry declares its probe in the manifest; endpoint and mcp are handled directly since their check is the protocol
// itself. Read-only, and goes over node:http(s) (nodeRequest) since a self-signed certificate must not fail the request.

// A probe is about reachability, not a job: no answer within this long is itself the finding.
const PROBE_TIMEOUT_MS = 10_000;
// Enough to name who answered; a probe should not pull a large body.
const MAX_BODY_BYTES = 64 * 1024;

const template = (source: string, config: Record<string, unknown>): string =>
    source.replace(/\$\{([a-zA-Z][a-zA-Z0-9]*)(:uri)?\}/g, (_match, field: string, uri: string | undefined) => {
        const value = String(config[field] ?? "");
        return uri === undefined ? value : encodeURIComponent(value);
    });

// Digs the caller's name out of the JSON body via the entry's declared dotted path; missing is ordinary.
const identityIn = (body: unknown, path: string): string | undefined => {
    let node: unknown = body;
    for (const key of path.split(".")) {
        if (typeof node !== "object" || node === null) {
            return undefined;
        }
        node = (node as Record<string, unknown>)[key];
    }
    if (typeof node === "string" && node.length > 0) {
        return node;
    }
    return typeof node === "number" ? String(node) : undefined;
};

// Maps a raw error code to the reader's terms; ENOTFOUND usually means localhost was typed for a service outside the
// container.
const transportReason = (error: unknown): string => {
    const code = (error as { code?: string } | undefined)?.code;
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
        return "that host does not resolve from this sandbox";
    }
    if (code === "ECONNREFUSED") {
        return "nothing is listening there";
    }
    if (code === "ETIMEDOUT" || code === "ECONNRESET") {
        return "it did not answer in time";
    }
    if (code?.includes("CERT") === true || code === "ERR_TLS_CERT_ALTNAME_INVALID") {
        return "its certificate was refused";
    }
    // Refused by this sandbox before anything was sent: a pasted token carrying a line break or a stray character.
    if (code === "ERR_INVALID_CHAR") {
        return "the token contains a line break or a character a request cannot carry, so nothing was sent. Paste it again";
    }
    return errorMessage(error);
};

// What each HTTP status means for a credential, said once so every entry refuses in the same words. A bearer the test
// traded for itself was just accepted by the sign-in service, so a 403 against it is about what it may do.
const httpReason = (status: number, traded: boolean): string => {
    if (status === 403 && traded) {
        return "the sign-in works, but what it was granted does not cover this request";
    }
    if (status === 401 || status === 403) {
        return "the credential was refused";
    }
    if (status === 404) {
        return "that address answered, but not with this service";
    }
    if (status >= 500) {
        return "the service itself is erroring";
    }
    return "the request was refused";
};

interface HttpProbe {
    readonly url: string;
    readonly oauth?: OAuthExchange | undefined;
    readonly method?: string | undefined;
    readonly headers?: Record<string, string> | undefined;
    readonly body?: string | undefined;
    readonly identity?: string | undefined;
    /** A dotted path that must hold `true` in the answer, for a service that answers 200 either way (Slack's `ok`). */
    readonly ok?: string | undefined;
    readonly insecure?: boolean | undefined;
    /** What to call the thing in the answer: "GitHub", "your model endpoint". */
    readonly subject: string;
    /** The bearer came from the test's own token trade (`oauth`), not from the form. */
    readonly traded?: boolean | undefined;
}

interface RawAnswer {
    readonly status: number;
    readonly contentType: string;
    readonly body: string;
}

// A body past MAX_BODY_BYTES is cut there: what it holds is then not JSON, and the probe reads it as reached, unnamed.
const send = async (url: URL, probe: HttpProbe, request: typeof nodeRequest): Promise<RawAnswer> => {
    const answer = await request(url, {
        method: probe.method ?? "GET",
        // GitHub's API answers 403 to a request without a User-Agent, whatever its token, which read as a refused one.
        headers: {
            accept: "application/json",
            "user-agent": "intentic-sandbox",
            ...probe.headers,
            ...(probe.body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: probe.body,
        insecure: probe.insecure === true,
        idleMs: PROBE_TIMEOUT_MS,
        idleError: () => Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }),
        maxBytes: MAX_BODY_BYTES,
    });
    return { status: answer.status, contentType: answer.headers["content-type"] ?? "", body: answer.body.toString("utf8") };
};

// Who answered, by the entry's dotted path into the answer's JSON. An MCP server may answer `initialize` as a short
// event stream (the probe's accept header allows it), notifications ahead of the reply among its events: the reply is
// the message carrying a result or an error.
const whoAnswered = (answer: RawAnswer, path: string): string | undefined => {
    if (answer.contentType.includes("text/event-stream")) {
        const reply = parseSseText(answer.body)
            .map(sseJson)
            .find((message) => isRecord(message) && ("result" in message || "error" in message));
        return identityIn(reply, path);
    }
    // A body that is not JSON (or was cut at the cap) names nobody; the service was still reached.
    return identityIn(parseJsonOr(answer.body, undefined), path);
};

const BODY_ERROR = z.object({ error: z.string().regex(/^[\w.-]{1,64}$/) });

// A 200 whose body says the call failed: its `error` code when it names one ("invalid_auth"), else just that it said no.
// Only a short code is repeated, never free text, which could carry back what was sent.
const refusedInBody = (answer: RawAnswer, path: string): string | undefined => {
    const body: unknown = parseJsonOr(answer.body, undefined);
    let node: unknown = body;
    for (const key of path.split(".")) {
        node = isRecord(node) ? node[key] : undefined;
    }
    if (node === true) {
        return undefined;
    }
    return BODY_ERROR.safeParse(body).data?.error ?? `${path}: false`;
};

const runHttpProbe = async (probe: HttpProbe, request: typeof nodeRequest): Promise<CapabilityProbe> => {
    let url: URL;
    try {
        url = new URL(probe.url);
    } catch {
        return { checked: true, ok: false, message: `"${probe.url}" is not an address this can be called at.` };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        return { checked: true, ok: false, message: `"${probe.url}" is not an http(s) address.` };
    }
    let answer: RawAnswer;
    try {
        answer = await send(url, probe, request);
    } catch (error) {
        return { checked: true, ok: false, message: `Could not reach ${url.host}: ${transportReason(error)}.` };
    }
    if (answer.status < 200 || answer.status >= 300) {
        return { checked: true, ok: false, message: `${probe.subject} answered ${answer.status}: ${httpReason(answer.status, probe.traded === true)}.` };
    }
    const refused = probe.ok === undefined ? undefined : refusedInBody(answer, probe.ok);
    if (refused !== undefined) {
        return { checked: true, ok: false, message: `${probe.subject} answered ${refused}: the credential was refused.` };
    }
    const reached = `Reached ${probe.subject}: it answered as itself.`;
    if (probe.identity === undefined) {
        return { checked: true, ok: true, message: reached };
    }
    const who = whoAnswered(answer, probe.identity);
    return who === undefined
        ? { checked: true, ok: true, message: reached }
        : { checked: true, ok: true, message: `Reached ${probe.subject}, authenticated as ${who}.`, who };
};

// A card whose credential is a delegated sign-in has nothing to test until someone has signed in: that is not a failure
// either.
const NOT_SIGNED_IN: CapabilityProbe = {
    checked: false,
    ok: false,
    message: "Nothing to test until someone signs in with this connection.",
};

// A refused trade in the words of the grant it tried; never the authority's own, which may echo the credential.
const refusedTrade = (grant: string): string =>
    grant === "client_credentials"
        ? "The app's credentials were refused: check the tenant ID, the client ID and the client secret's value. A client secret expires."
        : "The sign-in was refused: sign in with this connection again.";

const signedInProbe = async (plan: HttpProbe, oauth: OAuthExchange, request: typeof nodeRequest): Promise<CapabilityProbe> => {
    const grant = oauth.form["grant_type"] ?? "";
    if (grant === "refresh_token" && oauth.form["refresh_token"] === undefined) {
        return NOT_SIGNED_IN;
    }
    let target: OAuthProbeTarget;
    try {
        target = await probeOAuth(oauth, plan.url, request);
    } catch {
        // allow(silent-catch): the authority's answer may echo the credential, so a refusal is said only as one.
        return { checked: true, ok: false, message: refusedTrade(grant) };
    }
    return runHttpProbe({ ...plan, url: target.url, headers: { ...plan.headers, authorization: `Bearer ${target.token}` }, traded: true }, request);
};

// Not tested is not a failure: an ssh box, paired device or signed-in browser has no test besides using it.
const NO_TEST: CapabilityProbe = {
    checked: false,
    ok: false,
    message: "This one can't be tested from here: add it, and its entry will tell you where it stands.",
};

// Builds an HTTP probe from the entry's declared template, using the submitted config values.
const contributionProbe = (contribution: ResolvedContribution | undefined, config: Record<string, unknown>): CapabilityProbe | HttpProbe => {
    const spec = contribution?.spec;
    // A test that dials a service other than over HTTP (`connect`) is probe-dial.ts's.
    if (spec === undefined || spec.kind !== "cli" || spec.probe === undefined || "connect" in spec.probe) {
        return NO_TEST;
    }
    const declared = spec.probe;
    return {
        url: template(declared.url, config),
        oauth:
            declared.oauth === undefined
                ? undefined
                : {
                      tokenUrl: template(declared.oauth.tokenUrl, config),
                      form: Object.fromEntries(
                          Object.entries(declared.oauth.form)
                              .map(([key, value]) => [key, template(value, config)])
                              .filter(([, value]) => value !== ""),
                      ),
                  },
        method: declared.method,
        headers: Object.fromEntries(Object.entries(declared.headers ?? {}).map(([key, value]) => [key, template(value, config)])),
        identity: declared.identity,
        ok: declared.ok,
        insecure: declared.insecure,
        subject: spec.catalog.name,
    };
};

// endpoint and mcp are core: their check is the protocol itself (model list, `initialize`), so a pass means the next
// turn will work.
const coreProbe = (capability: Capability): CapabilityProbe | HttpProbe => {
    const config = capability.config as Record<string, unknown>;
    if (capability.kind === "endpoint") {
        const anthropic = config["protocol"] === "anthropic";
        const key = String(config["apiKey"] ?? "").trim();
        return {
            // The same URL discovery reads (endpoint-config.ts), so `http://host.docker.internal:11434` without its /v1
            // passes the test exactly when its models would be found.
            url: `${versionedBase(String(config["baseUrl"] ?? ""))}/models`,
            headers: key === "" ? {} : anthropic ? { "x-api-key": key, "anthropic-version": "2023-06-01" } : { authorization: `Bearer ${key}` },
            subject: "your model endpoint",
        };
    }
    if (capability.kind === "mcp") {
        // A sign-in's session (mcp-oauth/mcp-session.ts) is tested with its access token.
        const token = mcpBearerOf(capability.config.token) ?? "";
        return {
            url: String(config["url"] ?? ""),
            method: "POST",
            headers: {
                accept: "application/json, text/event-stream",
                ...(token === "" ? {} : { authorization: `Bearer ${token}` }),
            },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "initialize",
                params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "intentic-probe", version: "1" } },
            }),
            identity: "result.serverInfo.name",
            subject: "the MCP server",
        };
    }
    return NO_TEST;
};

// `registry` is the contribution registry the caller already built, kept as a parameter so this stays a pure function
// of its inputs.
export const probeCapability = async (
    registry: ReadonlyMap<string, ResolvedContribution>,
    capability: Capability,
    request: typeof nodeRequest = nodeRequest,
    databases: DatabaseClients = DATABASE_CLIENTS,
): Promise<CapabilityProbe> => {
    const config = capability.config as Record<string, unknown>;
    const dial = capability.kind === "cli" ? dialTargetOf(contributionFor(registry, capability.kind, config), capability.config) : undefined;
    if (dial !== undefined) {
        return dialProbe(dial, databases);
    }
    const plan = capability.kind === "cli" ? contributionProbe(contributionFor(registry, capability.kind, config), config) : coreProbe(capability);
    if ("checked" in plan) {
        return plan;
    }
    return plan.oauth === undefined ? runHttpProbe(plan, request) : signedInProbe(plan, plan.oauth, request);
};
