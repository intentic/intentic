import { providerHas } from "@intentic/sandbox-contract/models/providers/provider-traits";
import type { Context } from "hono";
import type { Logger } from "pino";
import { answerCovers } from "@intentic/sandbox-contract/models/plan-pools";
import { join } from "node:path";
import type { KeyedProvider } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";
import type { AppEnv } from "../../app-env.js";
import type { CompositionCore } from "../../composition.js";
import { tokenEquals } from "../../auth/token-equals.js";
import { isUnmeteredAllowanceText } from "../../engines/failure-sentences.js";
import { readableProviderText } from "../../engines/provider-error-text.js";
import { REQUEST_REFRAMED, RESPONSE_REFRAMED, forwardHeaders } from "../../http/forward-headers.js";
import { presentedToken } from "../../http/presented-token.js";
import { TRANSLATOR_GATEWAY_PATH } from "../../http/translator-gateway-url.js";
import { defineSlice } from "../../seams/slice.js";
import type { ProviderRefusalStore } from "../../usage/provider-refusals.js";
import type { AccountRefusalReport } from "../../usage/refusal-ends.js";
import { checkAnswered } from "../../usage/drift/contradictions.js";
import { namedReset } from "../../usage/reset-sentences.js";
import type { ServiceabilityDeps } from "../../usage/serviceability/serviceability.js";
import { opt } from "../../opt.js";
import { saysSpent } from "../run/frames/limits/limit-cause.js";
import { ownerWaitsOnAll, pinGroups } from "./accounts/placement.js";
import { withoutGoogleBlockedPhrases } from "./google-blocked-phrases.js";
import { awaitsRenewal, planLacksModel } from "./routed-refusal.js";
import { usageKey } from "./translator.js";
import { logPins, PINNED_MODEL_ID } from "./translator-prefixes.js";
import { VERIFY_REASON } from "./translator-verification.js";
import { type TranslatorGatewaySessions, translatorGatewaySessions } from "./translator-gateway-session.js";

/* THE DAEMON PLACES EVERY ROUTED REQUEST ON ONE ACCOUNT, so every refusal names the account that gave it.
   A routed loop (Gemini on OpenCode, Codex, the Claude Code harness on a routed model) used to send its requests straight
   to the translator, which chose the credential itself: round robin, retrying a refused request on at most five of the
   provider's credentials (translator.ts MAX_RETRY_CREDENTIALS). On 2026-11-08 a Gemini send on a sandbox holding 31
   Google accounts was tried on 5 of them, none the one with room, and refused; the daemon heard only the last refusal,
   could not say whose it was, and filed it under no account, so the verdict over all 31 accounts flip-flopped with every
   reading that came in after it.

   Every routed loop now sends here instead (`ALL /translator-gateway/<session>/*`, translator-gateway.routes.ts), with
   the translator's own bearer, and the request goes on to the translator with its headers as they came. The session is
   an address signed for one provider under the gateway's own key (translator-gateway-session.ts): this door sits on the
   daemon's HTTP server, which the sandbox's public address reaches, and the bearer is a constant every image bakes in,
   so an unsigned address is answered as no address at all, before the bearer is even read. One whose JSON body names a
   model is placed by the sandbox's one placement (accounts/placement.ts pinGroups): the provider's accounts that can
   serve that model, best first, then a spent one or two as probes, then, once every other said its plan lacks the
   model, one that has it and waits for it (placement.ts HELD_ASKS), each asked for by its own prefix (`<prefix>/<model>`,
   translator-prefixes.ts), which the translator serves on that credential alone. A spent allowance comes back from a
   known account: it is filed under that account with the provider's own words and reset, the account is re-read, and
   the next one is tried, each at most once per request. An answer streams through untouched and, once it has come
   whole, settles what that account had refused of the model before the request went out. When every account refused,
   the loop gets one of their refusals as it came, a throttle first (roundEnd). A request naming no model, or one with no
   account to pin, goes through unpinned, as it always did, unless every account left waits on its owner's verification:
   that one is answered with the provider's ask (ownerAsked), since the translator's own pick could land on one of them. */

// How much of a refusal's sentence is filed: enough for any provider's, short enough to stay readable in the ledger.
const MESSAGE_CHARS = 400;

// How long a round of giving credentials their prefixes stands before a request asks for another: one signed in since is
// pinned by the next request after it rather than only when someone opens the accounts list.
const PIN_MAX_AGE_MS = 10 * 60_000;

// Where the gateway's signing key is kept, under the auth root beside the privacy gateway's (privacy-gateway.key).
const SESSION_KEY_FILE = "translator-gateway.key";

/** One account a request may be pinned to: its auth file's name, the prefix the translator knows it by, whether it is
 * a spent account asked only as a probe, after every account that can serve, and whether it is held back for a round in
 * which every account asked before it said its plan lacks the model (placement.ts pinGroups). */
export interface PinCandidate {
    readonly account: string;
    readonly prefix: string;
    readonly probe?: boolean;
    readonly held?: boolean;
}

export interface TranslatorGateway {
    // `ALL /translator-gateway/{session}/*`.
    readonly route: (c: Context<AppEnv>) => Promise<Response>;
    // Where a routed loop sends one provider's model requests: this gateway on the daemon's loopback address, under a
    // session signed for that provider. Read where the loop is configured, never kept past a key the daemon still holds.
    readonly baseUrlFor: (provider: KeyedProvider) => Promise<string>;
    // When this gateway last filed a refusal naming its account for one provider's model, in ms; undefined when it has
    // filed none since the daemon started. What a turn's own failure is read against (failure-queries.ts).
    readonly attributedAt: (provider: string, model: string) => number | undefined;
    // When it last handed a loop a throttle on one provider's model (`throttled`, roundEnd), in ms; undefined when none
    // since the daemon started. What tells a turn refused on a 429 that no account's allowance was in question.
    readonly throttledAt: (provider: string, model: string) => number | undefined;
    // When it last handed a loop the translator's own bench of one provider's model, every account it asked resting there
    // (`benched`), in ms; undefined when none since the daemon started. A bench that outlasts a retry is on each account's
    // row already (TranslatorAccount.cooldowns) and a shorter one passes, so a turn that ends on it files no refusal of its
    // own over every account.
    readonly benchedAt: (provider: string, model: string) => number | undefined;
}

export interface TranslatorGatewayDeps {
    readonly translator: { readonly url: string; readonly token: string };
    // The daemon's own loopback address, which every address this mints starts with.
    readonly loopbackBase: string;
    readonly sessions: TranslatorGatewaySessions;
    // The accounts a request for this model may be pinned to, best first; empty sends it unpinned.
    readonly candidates: (provider: KeyedProvider, model: string) => Promise<readonly PinCandidate[]>;
    readonly refusals: Pick<ProviderRefusalStore, "record" | "settle">;
    // The other models an answer on `model` proves open on this account (plan-pools.ts answerCovers, read on its own
    // reading): Codex meters every model from one allowance, so an answer on one settles a refusal of another. None
    // given, an answer settles its own model alone.
    readonly covers?: ((provider: KeyedProvider, account: string, model: string) => Promise<(other: string) => boolean>) | undefined;
    // Checks the account's plan-limit reading against the request it just answered: a reading taken before `askedAt`
    // that called `model` spent is contradicted and re-read for this exact account (usage/drift/contradictions.ts),
    // instead of waiting for every account on the provider to read spent.
    readonly answered?: ((provider: KeyedProvider, account: string, model: string, askedAt: number) => Promise<void>) | undefined;
    // Re-measures one account that just refused, while its refusal is the freshest thing known about it.
    readonly reread: (provider: KeyedProvider, account: string) => void;
    // Re-reads the models one account runs: the translator turned a request for a model away from it (`unroutable`), so
    // the list its row carries, which keeps it out of that model's candidates, may be out of date.
    readonly unrouted?: ((provider: KeyedProvider, account: string) => void) | undefined;
    // The provider said this account's plan does not include the model, which the translator listed for it (`offPlan`):
    // the model leaves that account's list (translator-models.ts), so it is not placed there again.
    readonly offPlan?: ((provider: KeyedProvider, account: string, model: string) => void) | undefined;
    // The provider refused this account until its owner verifies it (`ownerWanted`), in its own words: kept, so the
    // account leaves every placement until the provider says it is done (translator-verification.ts).
    readonly verificationWanted?: ((provider: KeyedProvider, account: string, refusal: string) => Promise<boolean>) | undefined;
    // The accounts waiting on their owner when none is left that a request for this model could land on, pinned or not
    // (placement.ts ownerWaitsOnAll): a request with no candidate is then answered with the provider's ask rather than sent
    // unpinned. Empty, or not given, sends it unpinned.
    readonly awaitingOwner?: ((provider: KeyedProvider, model: string) => Promise<readonly string[]>) | undefined;
    // Where a provider's requests go instead of this gateway, when the subscriptions are not this daemon's (a runner's:
    // runners/sign-ins/model-relay.ts); undefined, or not given, is here.
    readonly elsewhere?: ((provider: KeyedProvider) => Promise<string | undefined>) | undefined;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly fetch?: typeof fetch;
    readonly now?: () => number;
}

/**
 * The accounts of a routed provider a request for `model` may be pinned to, in the order they are asked (placement.ts
 * pinOrder: those that can serve it best first, then a spent one or two as probes), each with the prefix the translator
 * knows it by; one it knows by none is left out.
 */
export const pinnedCandidates = async (deps: ServiceabilityDeps, provider: KeyedProvider, model: string): Promise<readonly PinCandidate[]> => {
    const { serving, probes, held } = await pinGroups(deps, provider, model, (account) => deps.cliProxy.accountPrefix(account) !== undefined);
    const candidate = (account: string, part: "serving" | "probe" | "held"): PinCandidate[] => {
        const prefix = deps.cliProxy.accountPrefix(account);
        if (prefix === undefined) {
            return [];
        }
        return [part === "probe" ? { account, prefix, probe: true } : part === "held" ? { account, prefix, held: true } : { account, prefix }];
    };
    return [
        ...serving.flatMap((account) => candidate(account, "serving")),
        ...probes.flatMap((account) => candidate(account, "probe")),
        ...held.flatMap((account) => candidate(account, "held")),
    ];
};

const isJson = (type: string | null): boolean => type !== null && /^application\/([\w.+-]*\+)?json\b/iu.test(type);

// What follows the session in the path, query included: what the translator is asked for.
const restOf = (c: Context<AppEnv>, session: string): string => {
    const url = new URL(c.req.url);
    const prefix = `${TRANSLATOR_GATEWAY_PATH}/${session}`;
    const path = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : "";
    return `${path === "" ? "/" : path}${url.search}`;
};

// A request body that can be pinned: a JSON object naming a model by a string the gateway has not pinned already. Every
// other field is carried as it came.
const PinnableBodySchema = z.looseObject({ model: z.string().min(1) });
type PinnableBody = z.infer<typeof PinnableBodySchema>;

interface Pinnable {
    readonly provider: KeyedProvider;
    readonly model: string;
    readonly body: PinnableBody;
}

const pinnableOf = (provider: KeyedProvider, contentType: string | null, raw: Uint8Array<ArrayBuffer> | undefined): Pinnable | undefined => {
    if (raw === undefined || raw.byteLength === 0 || !isJson(contentType)) {
        return undefined;
    }
    // A body this cannot read is the translator's to refuse, sent exactly as it came.
    const body = PinnableBodySchema.safeParse(parseJsonOr(new TextDecoder().decode(raw), undefined));
    return !body.success || PINNED_MODEL_ID.test(body.data.model) ? undefined : { provider, model: body.data.model, body: body.data };
};

// The same request with its model asked for on one account.
const pinnedBody = (asked: Pinnable, prefix: string): Uint8Array<ArrayBuffer> =>
    new TextEncoder().encode(JSON.stringify({ ...asked.body, model: `${prefix}/${asked.model}` }));

// A refusal read whole before anything of it reached the loop, kept so it can be handed on exactly as it came.
interface ReadRefusal {
    readonly status: number;
    readonly statusText: string;
    readonly headers: Headers;
    readonly bytes: Uint8Array<ArrayBuffer>;
    readonly text: string;
}

const readRefusal = async (response: Response): Promise<ReadRefusal> => {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return {
        status: response.status,
        statusText: response.statusText,
        headers: forwardHeaders(response.headers, RESPONSE_REFRAMED),
        bytes,
        text: new TextDecoder().decode(bytes),
    };
};

const handedOn = (refusal: ReadRefusal): Response =>
    new Response(refusal.bytes, { status: refusal.status, statusText: refusal.statusText, headers: refusal.headers });

/* WHAT ONE ACCOUNT'S REFUSAL IS, read in one place and in one order, since each word below is read only once the ones
   before it have not matched. Each grew from a day a refusal was read as the wrong thing:
   - `unrouted`: the translator's own 400 naming the account's prefix: it does not route the model to that credential (its
     plan, or a prefix it has not registered yet). Not the account's refusal; its model list is re-read.
   - `offPlan`: the provider's own word that this account's plan lacks the model, on a request the translator routed to it
     because its table says the plan has it: ChatGPT's 400 `model_not_found` ("The 'gpt-6.1-terra' model is not supported
     when using Codex with a ChatGPT account.", both Free sign-ins, 2026-11-20), Kimi's 401 "Your current subscription
     does not have access to …", or the translator's 503 `auth_unavailable` relaying either once it has rested the
     credential on that model (routed-refusal.ts planLacksModel). Read as ChatGPT's words alone, Kimi's was handed to the
     loop and failed the turn while another account's plan had the model. The model leaves that account's list.
   - `unverified`: Google's 403 VALIDATION_REQUIRED, which is the account's, not the request's: Google stopped serving it
     until its owner verifies it, and would serve the request on any other. Handed to the loop as it came, a turn failed
     with "Verify your account to continue." while thirty accounts had room, each time the translator's bench of it lapsed
     (2026-11-28, radarsuspam14, seven times). The ask is kept (verificationWanted), which takes the account out of every
     placement until Google says it is done.
   - `benched`: the translator's own answer for a credential it is resting on this model (`model_cooldown`), or one whose
     access token it is still renewing (routed-refusal.ts awaitsRenewal). Nothing reached the provider, and a bench is on
     the translator's listing of the account already (modelCooldowns).
   - `spent`: the provider's words say the allowance is spent, or name a reset further out than a retry
     (RETRY_HORIZON_S). Filed under the account that gave it, which is re-read.
   - `throttled`: any other 429, or RESOURCE_EXHAUSTED under another status. A 429 is not a spent allowance until the
     provider says so: Google answers RESOURCE_EXHAUSTED both for "Individual quota reached … Resets in 163h13m58s" and,
     when it is slowing requests down, for the bare "Resource has been exhausted (e.g. check quota).". Every 429 used to
     be filed as the first, so on 2026-11-14 a throttle on Gemini 3.8 Flash was filed against each of 31 accounts in turn,
     each re-read and answered by its own reading: about four hundred ready → spent → ready flips in an afternoon. No
     allowance is in question, so nothing is filed and nothing re-read.
   - `final`: anything else, handed to the loop as it came.
   Every one but `final` asks the next account. */
type Outcome = "unrouted" | "offPlan" | "unverified" | "benched" | "spent" | "throttled" | "final";

// The translator's own word for a credential it is resting (CLIProxyAPI's `model_cooldown` error code).
const TRANSLATOR_BENCH = /"model_cooldown"/u;

const outcomeOf = (refusal: ReadRefusal, prefix: string, now: number): Outcome => {
    const { status, text } = refusal;
    if (status === 400 && text.includes("model_not_found") && text.includes(`${prefix}/`)) {
        return "unrouted";
    }
    if ((status === 400 || status === 401 || status === 403 || status === 503) && planLacksModel(text)) {
        return "offPlan";
    }
    if (status === 403 && text.includes("VALIDATION_REQUIRED")) {
        return "unverified";
    }
    if ((status === 429 && TRANSLATOR_BENCH.test(text)) || (status === 503 && awaitsRenewal(text))) {
        return "benched";
    }
    // The words every runtime's rate limit is read by (limit-cause.ts): an allowance's, or a reset past a retry's.
    if (saysSpent(text, now)) {
        return "spent";
    }
    return status === 429 || /RESOURCE_EXHAUSTED/u.test(text) ? "throttled" : "final";
};

// How many accounts a throttled request is tried on before the loop gets the throttle back: asking all 31 at once only
// adds 31 requests to what is being throttled when the throttle is the model's. The loop's next retry starts past them
// (THROTTLE_REST_MS), so a throttle on these accounts alone is walked out of a few accounts per retry.
const THROTTLED_ASKS = 3;

/* AN ACCOUNT THAT THROTTLED A MODEL IS ASKED LAST FOR IT A WHILE. Google throttles one account's requests as well as a
   model's: on 2026-11-21 every Google account read 100% left, so the ranking tied them all and kept the translator's
   order (plan-pools.ts preferredAccount), every request in the sandbox went to the same first account, and the first three
   alphabetically answered "Resource has been exhausted" to every retry for minutes while 25 others answered a probe at
   once. With THROTTLED_ASKS at three and nothing remembering a throttle, each retry asked those three again and the turns
   ended as outages. So a throttle (or the translator's bench, which follows one) is remembered per account and model,
   and for THROTTLE_REST_MS the account goes behind every one that has not throttled, the one throttled longest ago first;
   an answer from it clears it. Nothing is filed: the verdict and Usage left still read the account's own allowance.
   It still goes ahead of every spent probe: it has room, and a probe asked first refused again, was filed again and
   forced a re-read of its quota, on every retry of the throttled loop. */
const THROTTLE_REST_MS = 10 * 60_000;

// Shaped like each wire's own error, so the loop shows the sentence instead of a parse failure.
const failure = (status: number, type: string, message: string): Response => Response.json({ type: "error", error: { type, message } }, { status });

// An answer streamed through as it came; once it has come whole, `settle` runs.
const answered = (response: Response, settle: () => void): Response => {
    const init = { status: response.status, statusText: response.statusText, headers: forwardHeaders(response.headers, RESPONSE_REFRAMED) };
    if (response.body === null) {
        settle();
        return new Response(null, init);
    }
    return new Response(response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ flush: settle })), init);
};

// One request on its way to the translator, as the loop sent it.
interface Outgoing {
    readonly url: string;
    readonly method: string;
    readonly headers: Headers;
    readonly raw: Uint8Array<ArrayBuffer> | undefined;
    readonly signal: AbortSignal;
}

// A Google request has the phrases Google refuses requests for written another way (google-blocked-phrases.ts), pinned or not.
const outgoingOf = async (c: Context<AppEnv>, translatorUrl: string, session: string, provider: KeyedProvider): Promise<Outgoing> => {
    const headers = forwardHeaders(c.req.raw.headers, REQUEST_REFRAMED);
    headers.set("accept-encoding", "identity");
    const raw = c.req.method === "GET" || c.req.method === "HEAD" ? undefined : new Uint8Array(await c.req.arrayBuffer());
    return {
        url: `${translatorUrl.replace(/\/$/u, "")}${restOf(c, session)}`,
        method: c.req.method,
        headers,
        raw: raw !== undefined && providerHas(provider, "refusesClaudeCodeMentions") ? withoutGoogleBlockedPhrases(raw) : raw,
        signal: c.req.raw.signal,
    };
};

// The gateway's deps with its defaults filled, and what it remembers of each provider's model: when it last filed a
// refusal for it, and when it last handed a loop a throttle on it or the translator's bench of it.
interface Gateway extends TranslatorGatewayDeps {
    readonly send: typeof fetch;
    readonly clock: () => number;
    readonly attributed: Map<string, number>;
    readonly throttled: Map<string, number>;
    readonly benched: Map<string, number>;
    // When each account last throttled (or was benched on) each model, keyed `provider:model:account` (THROTTLE_REST_MS).
    readonly resting: Map<string, number>;
}

const modelKey = (asked: Pinnable): string => `${asked.provider}:${asked.model}`;
const restingKey = (asked: Pinnable, account: string): string => `${modelKey(asked)}:${account}`;

// The candidates with every account resting on this model moved behind the others of its part, the one throttled longest
// ago first: an account that can serve stays ahead of every spent probe (THROTTLE_REST_MS). The order among the others is
// the ranking's. A rest that has run out is forgotten here.
const restedOrder = (g: Gateway, asked: Pinnable, candidates: readonly PinCandidate[]): readonly PinCandidate[] => {
    const now = g.clock();
    const restingSince = (candidate: PinCandidate): number | undefined => {
        const key = restingKey(asked, candidate.account);
        const at = g.resting.get(key);
        if (at !== undefined && now - at >= THROTTLE_REST_MS) {
            g.resting.delete(key);
            return undefined;
        }
        return at;
    };
    const rested = (part: readonly PinCandidate[]): PinCandidate[] => {
        const since = part.map((candidate) => ({ candidate, at: restingSince(candidate) }));
        const resting = since.flatMap(({ candidate, at }) => (at === undefined ? [] : [{ candidate, at }])).toSorted((one, other) => one.at - other.at);
        return [...since.flatMap(({ candidate, at }) => (at === undefined ? [candidate] : [])), ...resting.map(({ candidate }) => candidate)];
    };
    const held = candidates.filter((candidate) => candidate.held === true);
    const first = candidates.filter((candidate) => candidate.held !== true);
    return [...rested(first.filter((candidate) => candidate.probe !== true)), ...rested(first.filter((candidate) => candidate.probe === true)), ...held];
};

// The line a filed refusal leaves in the log.
interface RefusalLine {
    readonly provider: string;
    readonly account: string;
    readonly model: string;
    readonly status: number;
    resetsAt?: string;
}

// A spent allowance filed under the account that gave it, with the provider's own reset, and that account re-read. One
// a workspace's owner grants, or a free Grok account's cap, is filed as no reading measures (`unmetered`), as the turn's
// own path files it (classify-failure.ts refusalWrites): filed as an ordinary window, a Codex spend cap was answered by the account's next
// reading with room, and the next request on it was refused the same way.
const fileRefusal = async (g: Gateway, asked: Pinnable, candidate: PinCandidate, refusal: ReadRefusal): Promise<void> => {
    const at = g.clock();
    const message = readableProviderText(refusal.text).slice(0, MESSAGE_CHARS);
    const resetsAt = namedReset(message, at) ?? namedReset(refusal.text, at);
    const filed: AccountRefusalReport = { at, kind: "limit", message, account: candidate.account, model: asked.model };
    if (isUnmeteredAllowanceText(message) || isUnmeteredAllowanceText(refusal.text)) {
        filed.unmetered = true;
    }
    const line: RefusalLine = { provider: asked.provider, account: candidate.account, model: asked.model, status: refusal.status };
    if (resetsAt !== undefined) {
        filed.resetsAt = resetsAt;
        line.resetsAt = new Date(resetsAt * 1000).toISOString();
    }
    try {
        await g.refusals.record(asked.provider, filed);
        g.attributed.set(modelKey(asked), at);
    } catch (error) {
        g.logger.warn({ err: error, provider: asked.provider, account: candidate.account }, "translator gateway: a refusal could not be filed");
    }
    g.reread(asked.provider, candidate.account);
    g.logger.warn(line, "translator gateway: an account refused the request, trying the next");
};

// The other models an answer on this account proves open, where the gateway can read that. A reading that cannot be read
// costs the answer only the other models it would have covered, and the line says so.
const coveredBy = async (g: Gateway, asked: Pinnable, account: string): Promise<((other: string) => boolean) | undefined> =>
    g.covers?.(asked.provider, account, asked.model).catch((error: Error) => {
        g.logger.warn({ err: error, provider: asked.provider, account }, "translator gateway: the reading an answer covers other models by could not be read");
        return undefined;
    });

// What an answer on one account proves, once it has come whole: what that account had refused of the model before the
// request went out is over, and of every model the answer covers (a forced send on a cheaper Codex model is how a person
// finds the allowance back, while the composer goes on judging the model they were refused on). Nothing is proved by an
// answer the loop walked away from.
const settleOn = (g: Gateway, asked: Pinnable, candidate: PinCandidate, askedAt: number, signal: AbortSignal) => (): void => {
    if (signal.aborted) {
        return;
    }
    void coveredBy(g, asked, candidate.account)
        .then((covers) => g.refusals.settle(asked.provider, { account: candidate.account, model: asked.model, askedAt, ...opt("covers", covers) }))
        .catch((error: Error) => g.logger.warn({ err: error, provider: asked.provider, account: candidate.account }, "translator gateway: an answer could not settle"));
    void g.answered?.(asked.provider, candidate.account, asked.model, askedAt).catch((error: Error) =>
        g.logger.warn({ err: error, provider: asked.provider, account: candidate.account }, "translator gateway: an answer could not check the account's reading"),
    );
};

// The outcomes that pass an account over for the next, each with the accounts that gave it and the last refusal of it.
type PassedOver = Exclude<Outcome, "final">;

// What one request's round of asking has met so far, by outcome.
type Round = Map<PassedOver, { readonly accounts: string[]; last: ReadRefusal }>;

const met = (round: Round, outcome: PassedOver): readonly string[] => round.get(outcome)?.accounts ?? [];

// Whether every account asked so far said its plan lacks the model, or is one the translator does not route it to: the
// round the accounts held back for it are asked in (placement.ts HELD_ASKS). Any other refusal is the loop's to have.
const onlyOffPlan = (round: Round): boolean => [...round.keys()].every((outcome) => outcome === "offPlan" || outcome === "unrouted");

// What an account's refusal does besides passing it over: each outcome's own record (outcomeOf).
const recorded = async (g: Gateway, asked: Pinnable, candidate: PinCandidate, outcome: PassedOver, refusal: ReadRefusal): Promise<void> => {
    const { provider, model } = asked;
    const { account } = candidate;
    switch (outcome) {
        case "unrouted":
            g.unrouted?.(provider, account);
            return;
        case "offPlan":
            g.offPlan?.(provider, account, model);
            g.logger.warn({ provider, account, model, status: refusal.status }, "translator gateway: the provider said this account's plan does not include the model, trying the next");
            return;
        case "unverified":
            await g.verificationWanted?.(provider, account, refusal.text).catch((error: Error) => {
                g.logger.warn({ err: error, provider, account }, "translator gateway: an account's verification ask could not be kept");
                return false;
            });
            g.logger.warn({ provider, account, model, status: refusal.status }, "translator gateway: the provider wants this account's owner to verify it, trying the next");
            return;
        case "spent":
            await fileRefusal(g, asked, candidate, refusal);
            return;
        case "benched":
        case "throttled":
            g.resting.set(restingKey(asked, account), g.clock());
            return;
    }
};

// A throttle handed back to the loop, remembered for the turn that may end on it (throttledAt).
const handedThrottle = (g: Gateway, asked: Pinnable, round: Round): Response | undefined => {
    const throttle = round.get("throttled");
    if (throttle === undefined) {
        return undefined;
    }
    g.throttled.set(modelKey(asked), g.clock());
    g.logger.info(
        { provider: asked.provider, model: asked.model, status: throttle.last.status, accounts: throttle.accounts.length },
        "translator gateway: the provider is throttling this model, not refusing an allowance; the loop retries on its own backoff",
    );
    return handedOn(throttle.last);
};

// The line a request no account would take leaves: which accounts the translator is resting, which do not run the model,
// which the provider said do not have it on their plan, and which wait on their owner. All are skipped without a word of
// their own, so without it a turn refused that way named nobody (2026-11-19).
const nobodyTook = (g: Gateway, asked: Pinnable, round: Round): void => {
    g.logger.info(
        {
            provider: asked.provider,
            model: asked.model,
            benched: met(round, "benched"),
            unrouted: met(round, "unrouted"),
            offPlan: met(round, "offPlan"),
            unverified: met(round, "unverified"),
        },
        "translator gateway: no account would take the request (benched: the translator is resting it; unrouted: it does not run this model; offPlan: the provider said its plan does not include it; unverified: the provider is waiting on its owner)",
    );
};

/* WHAT THE LOOP GETS ONCE EVERY ACCOUNT WAS ASKED AND NONE ANSWERED, by what the round met, the first of:
   - a throttle (the last): an account that can serve is only slowing requests down, whatever another said after it, so
     the loop retries on its own backoff (throttledAt). Handed the spent probe or the translator's bench that followed
     it, the loop called the turn a spent allowance: the bench's `reset_seconds` is the translator's backoff, read as the
     provider's reset (limit-cause.ts saysSpent), and the turn filed a refusal under no account, over every account.
   - a spent allowance (the last refusal): each filed under the account that gave it already (attributedAt).
   - the translator's bench (the last): every other account asked is resting there. Remembered (benchedAt), so the turn
     that ends on it files nothing of its own: a bench that outlasts a retry is on each account's row already
     (translator-usage.ts modelCooldowns), and a shorter one passes.
   - the provider's ask for an owner, else its word that the plan lacks the model (the last): a person can act on either.
   - nothing but prefixes the translator does not route yet: undefined, and the caller sends the request unpinned. */
const roundEnd = (g: Gateway, asked: Pinnable, round: Round): Response | undefined => {
    const throttle = handedThrottle(g, asked, round);
    if (throttle !== undefined) {
        return throttle;
    }
    const spent = round.get("spent");
    if (spent !== undefined) {
        return handedOn(spent.last);
    }
    if (round.size > 0) {
        nobodyTook(g, asked, round);
    }
    const bench = round.get("benched");
    if (bench !== undefined) {
        g.benched.set(modelKey(asked), g.clock());
        return handedOn(bench.last);
    }
    const said = round.get("unverified") ?? round.get("offPlan");
    return said === undefined ? undefined : handedOn(said.last);
};

// Asks each candidate in turn, at most once, until one answers or refuses for something no other account could change
// (`final`, handed on as it came). Past THROTTLED_ASKS throttles, the throttle; otherwise how the round ended (roundEnd).
const placed = async (g: Gateway, outgoing: Outgoing, asked: Pinnable, candidates: readonly PinCandidate[]): Promise<Response | undefined> => {
    const round: Round = new Map();
    for (const candidate of candidates) {
        if (candidate.held === true && !onlyOffPlan(round)) {
            break;
        }
        const askedAt = g.clock();
        const { url, method, headers, signal } = outgoing;
        const response = await g.send(url, { method, headers, body: pinnedBody(asked, candidate.prefix), signal });
        if (response.ok) {
            g.resting.delete(restingKey(asked, candidate.account));
            return answered(response, settleOn(g, asked, candidate, askedAt, signal));
        }
        const refusal = await readRefusal(response);
        const outcome = outcomeOf(refusal, candidate.prefix, g.clock());
        if (outcome === "final") {
            return handedOn(refusal);
        }
        const seen = round.get(outcome);
        if (seen === undefined) {
            round.set(outcome, { accounts: [candidate.account], last: refusal });
        } else {
            seen.accounts.push(candidate.account);
            seen.last = refusal;
        }
        await recorded(g, asked, candidate, outcome, refusal);
        if (met(round, "throttled").length >= THROTTLED_ASKS) {
            return handedThrottle(g, asked, round);
        }
    }
    return roundEnd(g, asked, round);
};

/* NO ACCOUNT TO PIN, AND EVERY ONE LEFT WAITS ON ITS OWNER. Sent unpinned, the request goes to whichever credential the
   translator picks, and its own bench of an account Google wants verified lapses within the hour and with its restart:
   it could land on an account this sandbox has marked, and be refused with "Verify your account to continue.". It is
   answered here with that same sentence instead, which the turn codes (`account-not-verified`) and names the accounts
   by (verification-sentence.ts), and nothing reaches the provider. Undefined: send it unpinned. */
const ownerAsked = async (g: Gateway, asked: Pinnable): Promise<Response | undefined> => {
    const waiting =
        (await g.awaitingOwner?.(asked.provider, asked.model).catch((error: Error) => {
            g.logger.warn({ err: error, provider: asked.provider, model: asked.model }, "translator gateway: the accounts waiting on their owner could not be read, sending unpinned");
            return [];
        })) ?? [];
    if (waiting.length === 0) {
        return undefined;
    }
    g.logger.info(
        { provider: asked.provider, model: asked.model, unverified: waiting },
        "translator gateway: every account left waits on its owner's verification; answered with the provider's ask, not sent unpinned",
    );
    return failure(403, "permission_error", VERIFY_REASON);
};

// The pinned answer, or undefined where there is no account to pin the request to.
const pinnedAnswer = async (g: Gateway, outgoing: Outgoing, asked: Pinnable): Promise<Response | undefined> => {
    let candidates: readonly PinCandidate[];
    try {
        candidates = await g.candidates(asked.provider, asked.model);
    } catch (error) {
        g.logger.warn({ err: error, provider: asked.provider, model: asked.model }, "translator gateway: the accounts could not be ranked, sending unpinned");
        return undefined;
    }
    return candidates.length === 0 ? ownerAsked(g, asked) : placed(g, outgoing, asked, restedOrder(g, asked, candidates));
};

// The request as it came, to whichever credential the translator picks.
const unpinned = async (g: Gateway, outgoing: Outgoing): Promise<Response> => {
    const init: RequestInit = { method: outgoing.method, headers: outgoing.headers, signal: outgoing.signal };
    if (outgoing.raw !== undefined) {
        init.body = outgoing.raw;
    }
    const response = await g.send(outgoing.url, init);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers: forwardHeaders(response.headers, RESPONSE_REFRAMED) });
};

const routeOf =
    (g: Gateway) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        // An address this daemon did not sign, or one for a provider with nothing behind the gateway, is no address.
        const session = c.req.param("session") ?? "";
        const provider = await g.sessions.verify(session);
        if (provider === undefined) {
            return Response.json({ error: "unknown translator gateway session" }, { status: 404 });
        }
        // The bearer as well, as the translator itself would ask it.
        if (g.translator.token === "" || !tokenEquals(presentedToken(c.req.raw.headers), g.translator.token)) {
            return failure(401, "authentication_error", "This is the model translator's door, and the request did not carry its bearer.");
        }
        const outgoing = await outgoingOf(c, g.translator.url, session, provider);
        try {
            const asked = pinnableOf(provider, c.req.header("content-type") ?? null, outgoing.raw);
            return (asked === undefined ? undefined : await pinnedAnswer(g, outgoing, asked)) ?? (await unpinned(g, outgoing));
        } catch (error) {
            if (outgoing.signal.aborted) {
                return new Response(null, { status: 499 });
            }
            g.logger.warn({ err: error, provider }, "translator gateway: the translator could not be reached");
            return failure(502, "api_error", `The model translator could not be reached (${error instanceof Error ? error.message : "network error"}).`);
        }
    };

export const createTranslatorGateway = (deps: TranslatorGatewayDeps): TranslatorGateway => {
    const g: Gateway = { ...deps, send: deps.fetch ?? fetch, clock: deps.now ?? Date.now, attributed: new Map(), throttled: new Map(), benched: new Map(), resting: new Map() };
    return {
        route: routeOf(g),
        baseUrlFor: async (provider) => (await deps.elsewhere?.(provider)) ?? `${deps.loopbackBase}${TRANSLATOR_GATEWAY_PATH}/${await deps.sessions.sign(provider)}`,
        attributedAt: (provider, model) => g.attributed.get(`${provider}:${model}`),
        throttledAt: (provider, model) => g.throttled.get(`${provider}:${model}`),
        benchedAt: (provider, model) => g.benched.get(`${provider}:${model}`),
    };
};

/** The daemon's translator gateway, over its finished services: what the raw route serves and a turn's failure reads. */
export interface TranslatorGatewaySlice {
    readonly translatorGateway: TranslatorGateway;
}

export const translatorGatewaySlice = defineSlice<TranslatorGatewaySlice>({
    build: ({ config, logger, authRoot, whole }: Pick<CompositionCore, "config" | "logger" | "authRoot" | "whole">) => ({
        translatorGateway: createTranslatorGateway({
            // On a runner the accounts, and so the placing, are the parent's: its loops send to the parent's own gateway.
            elsewhere: (provider) => whole().parentModels.baseUrlFor(`translator:${provider}`),
            translator: config.translator,
            loopbackBase: `http://127.0.0.1:${String(config.sandbox.port)}`,
            sessions: translatorGatewaySessions(join(authRoot, SESSION_KEY_FILE)),
            // Credentials signed in since the last round get their prefixes first; a refused one stays out of the ranking.
            candidates: async (provider, model) => {
                const services = whole();
                await services.cliProxy
                    .pinAccounts({ maxAgeMs: PIN_MAX_AGE_MS })
                    .then((report) => logPins(logger, report))
                    .catch((error: Error) => logger.warn({ err: error }, "translator: could not pin credentials"));
                return pinnedCandidates(services, provider, model);
            },
            refusals: {
                record: (provider, refusal) => whole().providerRefusals.record(provider, refusal),
                settle: (provider, answer) => whole().providerRefusals.settle(provider, answer),
            },
            covers: async (provider, account, model) => {
                const reading = (await whole().headroom.read())[usageKey(provider, account)];
                return (other) => other !== model && answerCovers(reading, { id: model }, { id: other });
            },
            answered: (provider, account, model, askedAt) => checkAnswered(whole(), provider, account, model, askedAt),
            reread: (provider, account) =>
                void whole().headroom.refresh({ scope: { providers: [provider], account: usageKey(provider, account) }, maxAgeMs: 0 }),
            unrouted: (_provider, account) => whole().cliProxy.recheckModels(account),
            offPlan: (_provider, account, model) => void whole().cliProxy.refuseModel(account, model),
            verificationWanted: (_provider, account, refusal) => whole().cliProxy.verificationWanted(account, refusal),
            awaitingOwner: (provider, model) => ownerWaitsOnAll(whole(), provider, model),
            logger,
        }),
    }),
});
