import { providerHas } from "@intentic/sandbox-contract/models/providers/provider-traits";
import type { Logger } from "pino";
import { type ChildProcess, spawn } from "node:child_process";
import { spawnAs } from "../../workload/workload-class.js";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import type { AccountUsage, TranslatorAccounts } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { bindingWindow, SPENT_UTILIZATION } from "@intentic/sandbox-contract/models/plan-pools";
import { cliProxyIdOf, providerSpec } from "@intentic/sandbox-contract/models/provider-specs";
import { type KeyedProvider, KeyedProviderSchema } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import type { Model, TranslatorStatus, TranslatorVerification } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { providerLabel, reportsPlanLimits } from "@intentic/sandbox-contract/models/agent-catalog";
import type { Config } from "../../env.config.js";
import type { Services } from "../../composition.js";
import {
    type EndpointEntries,
    endpointEntries,
    type EndpointsAnswer,
    endpointsPut,
    endpointsYaml,
    NO_ENDPOINTS,
    translatedEndpoints,
} from "../../endpoints/endpoint-translator.js";
import { DAEMON_OWNER, workloadStamp } from "../../seams/workload-stamp.js";
import { onRuntimeChange } from "../../seams/runtime-feed.js";
import { engineBinary, engineReady, engineServing, onEngineCarryOver, resolveEngine } from "../../engines/engine-resolve.js";
import type { AccountUsageStore } from "../../usage/account-usage.js";
import type { HeadroomSource } from "../../usage/headroom.js";
import { authFileCooling, fetchTranslatorUsage, type TranslatorAuthFile } from "../../usage/translator-usage.js";
import type { AnswerWatch } from "../../usage/drift/answer-vocabulary.js";
import { superviseTranslator, swapOnEngineMoves } from "./translator-supervisor.js";
import { authFilesOnDisk, cliProxyAuthDir, connectedTranslatorProviders, enabledNames, providerAccountRows, providerFiles } from "./translator-auth-files.js";
import { createAccountPinning, logPins, type PinReport } from "./translator-prefixes.js";
import { createCredentialModels, knownListsFile, meteredModels, refusedModelsFile, retiredIn } from "./translator-models.js";
import { translatorWindows } from "./routes/translator-windows.js";
import { tableModels } from "./translator-table.js";
import { translatorCatalogUrl } from "./translator-catalog-source.js";
import { type AwaitingVerification, createAccountVerification, verificationLedgerFile } from "./translator-verification.js";

// CLIProxyAPI: a bundled Go proxy holding the user's Codex/Grok/Kimi/Gemini subscriptions and re-serving them keyed by
// model id, on every wire a loop here speaks: Anthropic Messages (the Claude Code harness), OpenAI Responses (native
// Codex), OpenAI Chat Completions (OpenCode's Gemini provider) and Gemini's own (the Gemini catalog). Any loop that
// speaks one of those can reach any subscription it holds. Config is static; accounts are added/removed at runtime via
// the Management API, no restart needed.

// Our provider ids to CLIProxyAPI's (grok/xai, gemini/antigravity), derived from each provider's spec row.
const CLIPROXY_PROVIDER: Record<KeyedProvider, string> = Object.fromEntries(
    KeyedProviderSchema.options.map((provider) => [provider, cliProxyIdOf(provider) ?? provider] as const),
) as Record<KeyedProvider, string>;

// The auth dir and what sits in it, read without the proxy (translator-auth-files.ts), named here with the rest.
export { authFilesOnDisk, cliProxyAuthDir, connectedTranslatorProviders };

// Whether this daemon's proxy process is up: spawned and not yet exited (translator-supervisor.ts).
export const translatorRunning = (): boolean => engineServing("translator") !== undefined;

// Whether starting the translator would serve anything: a subscription or a user's own endpoint connected.
export const translatorWanted = async (services: Pick<Services, "authRoot" | "capabilities">): Promise<boolean> =>
    (await connectedTranslatorProviders(services.authRoot)).size > 0 || translatedEndpoints(await services.capabilities.list()).length > 0;

// The word 'rebuild' is required: the UI matches it to route the error to the Environment card.
export const TRANSLATOR_BINARY_MISSING =
    "This sandbox's image doesn't include the model translator yet: rebuild it from the Environment card in Sandbox ▸ Environment to add it.";
// The rendered server config, outside the agent's reach; the login subprocess shares it via --config.
export const cliProxyConfigPath = (config: Config): string => join(config.historyRoot, "translator", "config.yaml");
// The Management API base (localhost-only) on the same port that serves the Anthropic endpoint. CLIProxyAPI 8.2.0 retired
// the built-in `/v0/management` routes, returning 404 for every one; `/v8/management` is served by both 8.1.x and 8.2.0.
export const cliProxyManagementUrl = (config: Config): string => `${config.translator.url.replace(/\/$/, "")}/v8/management`;
// How OpenCode's Google provider reaches the translator: its root and bearer, and in the root's place the daemon's gateway,
// which places each request on one Google account (translator-gateway.ts), its address minted at each server boot.
export const openCodeGeminiReach = (config: Config, gateway: () => Promise<string>) => ({ baseUrl: config.translator.url, token: config.translator.token, gateway });

// Every field is written explicitly: an omitted key unmarshals to Go's zero value, not CLIProxyAPI's documented
// default. `antigravity-credits` is off on purpose: the paid-credits fallback must not spend real money unasked.
// Retries one request across at most this many accounts; CLIProxyAPI's own default (0) means the whole fleet. Only an
// unpinned request is retried so: one the gateway pinned (translator-gateway.ts) is eligible on its own account alone.
const MAX_RETRY_CREDENTIALS = 5;

// Stripped from every request at the proxy's edge; `prompt_cache_key` stays, keeping the session cache warm.
const FILTERED_PARAMETERS = ["prompt_cache_retention", "prompt_cache_options"];

// The Management API's key, never the request path's bearer. That bearer is an image constant every routed harness is
// handed, while this key reaches every credential the proxy holds. It must also appear nowhere else in the config:
// CLIProxyAPI 8.1+ hashes a plaintext `secret-key` to bcrypt on each config save and refuses any save that would leave
// the same plaintext elsewhere in the file, so a key shared with `api-keys` fails every runtime write (an endpoint sync)
// with a 500. Minted per daemon life and kept only here: the proxy is this process's own child, its config rendered
// again at each spawn, and the copy on disk turns to a hash after the first save anyway.
const MANAGEMENT_KEY = randomBytes(32).toString("base64url");
export const cliProxyManagementKey = (): string => MANAGEMENT_KEY;

// Exported for the test alone: the proxy is a separate binary reading this file, so the rendered output is the only
// assertable surface.
// Rendered in the v8 layout (`config-version: 8`), accepted by both CLIProxyAPI 8.1.x and 8.2.0.
export const renderConfig = (opts: { port: number; sandboxPort: number; authDir: string; apiKey: string; managementKey: string; compat: string }): string =>
    [
        `config-version: 8`,
        `models:`,
        `  catalog: ${JSON.stringify(translatorCatalogUrl(opts.sandboxPort))}`,
        `server:`,
        `  host: "127.0.0.1"`,
        `  port: ${opts.port}`,
        `oauth:`,
        `  auth-dir: ${JSON.stringify(opts.authDir)}`,
        `  providers:`,
        `    antigravity:`,
        `      antigravity-credits: false`,
        `access:`,
        `  api-keys:`,
        `    - ${JSON.stringify(opts.apiKey)}`,
        `management:`,
        `  allow-remote: false`,
        `  secret-key: ${JSON.stringify(opts.managementKey)}`,
        `routing:`,
        `  retry:`,
        `    max-retry-credentials: ${MAX_RETRY_CREDENTIALS}`,
        `requests:`,
        `  payload:`,
        `    filter:`,
        `      - models:`,
        `          - name: "*"`,
        `        params:`,
        ...FILTERED_PARAMETERS.map((parameter) => `          - ${JSON.stringify(parameter)}`),
        ...(opts.compat === "" ? [] : [opts.compat]),
        ``,
    ].join("\n");

const portOf = (url: string): number | undefined => {
    try {
        const parsed = new URL(url);
        return parsed.port !== "" ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
    } catch {
        return undefined;
    }
};

// How long after spawn the quota sweep runs first: enough for the API to listen, short of an early tab open.
const WARMUP_DELAY_MS = 15_000;

// Starts CLIProxyAPI and keeps it alive for the daemon's life; best-effort and non-throwing, returns immediately. No-op
// when no translator is baked (empty translator URL).
export const startTranslator = (services: Services): void => {
    const { config, authRoot, logger } = services;
    if (config.translator.url === "") {
        return;
    }
    const port = portOf(config.translator.url);
    if (port === undefined) {
        logger.warn({ url: config.translator.url }, "translator: unparseable TRANSLATOR_URL, not starting");
        return;
    }
    const authDir = cliProxyAuthDir(authRoot);
    const configPath = cliProxyConfigPath(config);

    const busy = (): boolean => services.conversations.activeTurnCount() > 0;
    const supervisor = superviseTranslator({
        // Falls back from a store copy, to the pack install, to the bare name, reported as missing.
        resolve: async () => ({ ...(await resolveEngine("translator")), binary: (await engineBinary("translator")) ?? "cli-proxy-api" }),
        spawn: async (binary) => {
            await mkdir(authDir, { recursive: true });
            await mkdir(dirname(configPath), { recursive: true });
            // Resolved before spawn so the proxy serves these at once; a down server keeps its persisted entry.
            const compat = endpointsYaml(
                await endpointEntries(services).catch((error: unknown) => {
                    logger.warn({ err: error }, "translator: endpoint list unavailable, starting without the owner's own endpoints");
                    return NO_ENDPOINTS;
                }),
            );
            const rendered = renderConfig({ port, sandboxPort: config.sandbox.port, authDir, apiKey: config.translator.token, managementKey: cliProxyManagementKey(), compat });
            await writeFile(configPath, rendered, { mode: 0o600 });
            // Daemon-owned and stamped, so the in-life sweep never reads it as abandoned. A plain child in the daemon's
            // own process group, so a crashed daemon's copy is reclaimed with it by netd (supervise.blood).
            return spawnAs({ class: "helper" }, binary, ["--config", configPath], {
                stdio: ["ignore", "pipe", "pipe"],
                env: { ...process.env, ...workloadStamp(DAEMON_OWNER) },
            });
        },
        busy,
        logger,
    });

    const started = supervisor.start().catch((error: unknown) => logger.warn({ err: error }, "translator: initial start failed"));

    // An Update, revert or channel switch on the Environment card (or the daily check) moves the store's pointer, not
    // the running proxy; this carries the proxy over to the selected copy once nothing is mid-turn. Every pointer move
    // publishes `engines` (engines/engines.ts, engine-install.ts).
    swapOnEngineMoves(supervisor, {
        started,
        busy,
        enginesMoved: (heard) =>
            onRuntimeChange((domains) => {
                if (domains.includes("engines")) {
                    heard();
                }
            }, logger),
        runSettled: (heard) => services.events.subscribe("run.settled", heard),
        logger,
    });
    // The owner's own press on the card does not wait for that idle moment (engines.ts).
    onEngineCarryOver("translator", supervisor.swapNow);

    // Warms headroom once the proxy should be up, so the first tab after a restart isn't cold, and takes any credential
    // that can serve nothing out of the rotation before it catches a turn.
    setTimeout(() => {
        void services.headroom.refresh({ scope: { providers: KeyedProviderSchema.options }, maxAgeMs: 0 });
        void services.cliProxy
            .benchUnusable()
            .then((benched) =>
                benched.length === 0 ? undefined : logger.warn({ accounts: benched }, "translator: benched credentials that can serve no turn"),
            )
            .catch((error: unknown) => logger.warn({ err: error }, "translator: could not bench unusable credentials"));
        // Every credential reachable on its own prefix, so the gateway (translator-gateway.ts) can place each request.
        void services.cliProxy
            .pinAccounts()
            .then((report) => logPins(logger, report))
            .catch((error: Error) => logger.warn({ err: error }, "translator: could not pin credentials"));
    }, WARMUP_DELAY_MS).unref();
};

// Management API client and login orchestration for /translator routes and the routed-turn gate. Codex/Grok/Kimi are
// device-code logins the proxy polls to completion; Google is a redirect whose landing URL `complete` hands back.
interface TranslatorLogin {
    readonly url: string;
    readonly code: string;
    readonly state: string;
    readonly flow: "device" | "redirect";
}

export interface CliProxyClient {
    // Connection inventory with on-file headroom; never waits on upstream, since it gates every turn's start.
    readonly accounts: () => Promise<TranslatorAccounts>;
    // The routed half of the headroom service: one target per auth file whose quota the proxy can read.
    readonly headroom: HeadroomSource;
    // The one account a pushed reading can be filed under, only when a provider holds exactly one file.
    readonly sharedUsageKey: (provider: KeyedProvider) => Promise<string | undefined>;
    // Takes every credential that can serve no turn out of the proxy's rotation, answering with the names it benched.
    readonly benchUnusable: () => Promise<string[]>;
    // Gives each credential the prefix that pins a request to it alone (translator-prefixes.ts) where it lacks one; a
    // round younger than `maxAgeMs` is not run again. Best effort, answering what it pinned and what refused, once each.
    readonly pinAccounts: (options?: { readonly maxAgeMs?: number }) => Promise<PinReport>;
    // That prefix for one credential, by file name, once it is known to carry it; undefined leaves it unpinned.
    readonly accountPrefix: (name: string) => string | undefined;
    // `redirect` asks for the loopback-redirect sign-in where a provider has both (Codex): the caller passes it only when
    // someone of the owner's is watching that loopback address (loopback-bridge.ts), since anywhere else the page
    // dead-ends and a device code is the easier thing to carry.
    readonly connect: (provider: KeyedProvider, options?: { readonly redirect?: boolean }) => Promise<TranslatorLogin>;
    readonly status: (provider: KeyedProvider, state: string) => Promise<TranslatorStatus>;
    readonly complete: (input: { provider: KeyedProvider; redirectUrl: string; state: string }) => Promise<void>;
    readonly disconnect: (provider: KeyedProvider, name: string) => Promise<void>;
    readonly models: (provider: KeyedProvider) => Promise<Model[]>;
    // What a request on this model may hold, whichever of the provider's accounts takes it (routes/translator-windows.ts);
    // undefined where nobody publishes it.
    readonly contextWindow: (provider: KeyedProvider, model: string) => Promise<number | undefined>;
    // Every model id a connected, enabled credential of this provider is registered for: what the plans cover, read
    // whatever the proxy has benched right now. The proxy's /v1/models drops a model for as long as its only credential is
    // suspended, which for a spent ChatGPT allowance is days; this is the list that does not. Empty on any failure.
    readonly planModels: (provider: KeyedProvider) => Promise<string[]>;
    // Reads one credential's model list again (translator-models.ts): the translator turned a request for a model away
    // from it, so the list its row carries may be out of date.
    readonly recheckModels: (name: string) => void;
    // The provider refused this model on this credential as off its plan: off its list for days (translator-models.ts).
    readonly refuseModel: (name: string, model: string) => Promise<void>;
    // What the provider refused on enabled credentials and none of their lists carries, which /v1/models still offers.
    readonly refusedModels: (provider: KeyedProvider) => Promise<string[]>;
    // The models a reading of any of this provider's accounts says it retired (AccountUsage.retiredModels), which the
    // translator's own listing goes on offering.
    readonly retiredModels: (provider: KeyedProvider) => Promise<string[]>;
    // Lets every such refusal go, for a press asking whether a plan changed (translator-models.ts `forgetRefused`).
    readonly forgetRefusedModels: () => Promise<readonly string[]>;
    // The provider refused a request on this credential until its owner verifies it (the gateway's refusal text): kept
    // until the provider says it is done (translator-verification.ts). False where the refusal named no page, which is
    // then no such refusal.
    readonly verificationWanted: (name: string, refusal: string) => Promise<boolean>;
    // Asks the provider now whether this one account still waits on its owner (translator-verification.ts `settle`), for a
    // person back from its page. Undefined where no such account is connected.
    readonly checkVerification: (provider: KeyedProvider, name: string) => Promise<TranslatorVerification["verification"] | undefined>;
    // Replaces the running proxy's whole endpoint list, since the daemon owns every entry; rejects when the proxy can't
    // be reached, and answers how it took the list otherwise, with the proxy's own words for a refusal.
    readonly putEndpoints: (entries: EndpointEntries) => Promise<EndpointsAnswer>;
}

// Namespaced by provider since the store is shared with native accounts and a file name is unique only within one.
// Exported for translator.routes.ts, which forgets a disconnected account's snapshot.
export const usageKey = (provider: KeyedProvider, name: string): string => `${provider}:${name}`;

// Google's channel bills a Code Assist project the sign-in discovers. CLIProxyAPI's management login only warns when
// that discovery comes back empty and files the credential anyway, and its selector reads such a credential as
// healthy; every turn it then catches dies at "antigravity auth missing project_id". No project means dead, not slow.
const projectless = (provider: KeyedProvider, file: TranslatorAuthFile): boolean => providerHas(provider, "needsProject") && (file.project_id ?? "").trim() === "";

// The bench reason on the row, in the words of the thing that is missing.
const NO_PROJECT_REASON = "no Antigravity project on this Google account";

// Said when the sign-in itself produced one: the account is named, and the only fix is Google's own onboarding.
const noProjectSignIn = (email: string | undefined): string =>
    `Google signed in${email === undefined ? "" : ` as ${email}`}, but that account has no Antigravity project, so no turn can run on it. Open antigravity.google.com once with that account to finish Google's setup, then connect it here again.`;

// The models the proxy will route to one credential; empty when it cannot say, which costs a coverage check or a plan
// listing its models, never the caller's answer.
const credentialModels = async (fetchFn: typeof fetch, managementUrl: string, headers: Record<string, string>, name: string): Promise<string[]> => {
    // an unreachable proxy lists no models, the same answer as a credential it serves nothing on.
    const response = await fetchFn(`${managementUrl}/credentials/models?name=${encodeURIComponent(name)}`, { headers }).catch(() => undefined);
    if (response === undefined || !response.ok) {
        return [];
    }
    const body = (await response.json().catch(() => ({}))) as { models?: { id?: unknown }[] };
    return (body.models ?? []).flatMap((model) => (typeof model.id === "string" && model.id !== "" ? [model.id] : []));
};

// Clears the proxy's routing state for one credential (by its `auth_index`) and nothing upstream. Best effort: a lift
// that fails leaves the bench standing, and the next reading tries again.
const quotaReset =
    (fetchFn: typeof fetch, managementUrl: string, auth: Record<string, string>) =>
    async (authIndex: string): Promise<void> => {
        await fetchFn(`${managementUrl}/routing/cooldown/reset`, {
            method: "POST",
            headers: { ...auth, "content-type": "application/json" },
            body: JSON.stringify({ auth_index: authIndex }),
            // an unanswered lift leaves the bench as it was, and the next reading retries it.
        }).catch(() => undefined);
    };

// The proxy benches a credential that hit its limit until the reset the provider quoted, and asks nothing upstream
// before then. A limit that reopens early (a reset spent on the provider's own page, a plan upgraded) leaves every turn
// refused locally with a `model_cooldown` 429 for days, while the provider would serve. A reading taken after the bench
// with room in every pool is the provider's later word, so the bench is dropped (quotaReset): this answers the
// `auth_index` to lift, if any. An operator's switch, a reading that still shows a full pool, and a bench undated by the
// listing are left alone, and so is a bench only the account's owner can lift (`verify`): Google's quota endpoint
// answers for an account it refuses every turn (google/account-verification.ts), so only Google's own word that the
// verification is done lifts that one (translator-verification.ts).
const staleBench = (file: TranslatorAuthFile, usage: AccountUsage): string | undefined => {
    const cooling = authFileCooling(file);
    if (cooling === undefined || file.disabled === true || cooling.verify !== undefined || file.auth_index === undefined) {
        return undefined;
    }
    const benchedAt = Date.parse(file.updated_at ?? "");
    const binding = bindingWindow(usage);
    return !(usage.measuredAt > benchedAt) || binding === undefined || binding.utilization >= SPENT_UTILIZATION ? undefined : file.auth_index;
};

// Every held subscription: read from the running proxy when up, else its auth-dir on disk. The disk fallback is the
// difference between 'couldn't ask' and 'nothing there' while the proxy boots or restarts; a proxy known to be down is
// not asked at all.
const listAuthFiles = async (ask: {
    readonly fetchFn: typeof fetch;
    readonly managementUrl: string;
    readonly auth: Readonly<Record<string, string>>;
    readonly authDir: string;
    readonly running: (() => boolean) | undefined;
    readonly onRefused?: (status: number) => void;
    readonly onListed?: () => void;
}): Promise<TranslatorAuthFile[]> => {
    if (ask.running?.() === false) {
        return authFilesOnDisk(ask.authDir);
    }
    const response = await ask.fetchFn(`${ask.managementUrl}/credentials`, { headers: ask.auth }).catch(() => undefined);
    if (response === undefined) {
        return authFilesOnDisk(ask.authDir);
    }
    if (!response.ok) {
        ask.onRefused?.(response.status);
        return authFilesOnDisk(ask.authDir);
    }
    ask.onListed?.();
    return ((await response.json()) as { files?: TranslatorAuthFile[] }).files ?? [];
};

export const createCliProxyClient = (params: {
    managementUrl: string;
    // The proxy's `secret-key` (cliProxyManagementKey), never the request path's bearer.
    managementKey: string;
    configPath: string;
    authDir: string;
    // Read only: readings are written by the headroom service, which is the one place a failed read is marked.
    usageStore: Pick<AccountUsageStore, "read">;
    // Where the provider's refusals of a model on one credential are kept (translator-models.ts).
    refusedPath?: string;
    // Where each credential's last model list is kept, so a boot judges plans before the proxy answers (translator-models.ts).
    planModelsPath?: string;
    // Where the accounts waiting on their owner's verification are kept (translator-verification.ts).
    verificationPath?: string;
    answers?: AnswerWatch;
    fetchFn?: typeof fetch;
    binaryPresent?: () => Promise<boolean>;
    spawnFn?: typeof spawn;
    // Whether the proxy process is up (translatorRunning). False, nothing asks its Management API: the subscriptions
    // are read off the auth dir and none of their quotas is read, which only the proxy can. Absent, it is always asked.
    running?: () => boolean;
    logger?: Pick<Logger, "warn">;
}): CliProxyClient => {
    const { managementUrl, managementKey, configPath, authDir, usageStore, logger } = params;
    const fetchFn = params.fetchFn ?? fetch;
    // Counts as present: a core image bakes none, and an installed binary may be invisible to PATH.
    const binaryPresent = params.binaryPresent ?? (() => engineReady("translator"));
    const spawnFn = params.spawnFn ?? spawn;
    const auth = { authorization: `Bearer ${managementKey}` };
    // Read off the files, since the listing does not say which carry their prefix.
    const pinning = createAccountPinning({ managementUrl, auth, files: () => authFilesOnDisk(authDir), fetchFn });
    // What each credential's plan includes, kept between reads of the rows (translator-models.ts).
    const credentialLists = createCredentialModels({
        read: (name) => credentialModels(fetchFn, managementUrl, auth, name),
        store: params.refusedPath === undefined ? undefined : refusedModelsFile(params.refusedPath),
        lists: params.planModelsPath === undefined ? undefined : knownListsFile(params.planModelsPath),
    });

    // No binary in the image needs a rebuild; a binary that's present but not answering is mid-boot or mid-restart and
    // just needs a moment.
    const unreachable = async (cause?: unknown): Promise<Error> =>
        (await binaryPresent())
            ? new Error("The model translator isn't answering yet: it may still be starting up. Try again in a moment.", { cause })
            : new Error(TRANSLATOR_BINARY_MISSING, { cause });

    // A non-OK listing falls back silently to disk files without `auth_index`, blinding quota and verification reads;
    // log once per status code so a retired or rejected management endpoint is visible immediately.
    let refusedListingStatus: number | undefined;
    const listFiles = (): Promise<TranslatorAuthFile[]> =>
        listAuthFiles({
            fetchFn,
            managementUrl,
            auth,
            authDir,
            running: params.running,
            onRefused: (status) => {
                if (refusedListingStatus !== status) {
                    refusedListingStatus = status;
                    logger?.warn({ status }, "translator: management credential listing refused, falling back to auth dir");
                }
            },
            onListed: () => {
                refusedListingStatus = undefined;
            },
        });

    // xAI/Kimi logins are device flows over the Management API: returns a verification URL and code, then polls to
    // completion in the background.
    const connectDevice = async (provider: "grok" | "kimi"): Promise<TranslatorLogin> => {
        const vendor = providerSpec(provider)?.vendor ?? provider;
        const response = await fetchFn(`${managementUrl}/oauth/auth-url?provider=${encodeURIComponent(CLIPROXY_PROVIDER[provider])}`, { headers: auth }).catch(
            async (err: unknown) => {
                throw await unreachable(err);
            },
        );
        if (!response.ok) {
            throw new Error(`${vendor} subscription login failed to start (${response.status})`);
        }
        const body = (await response.json()) as { url?: string; user_code?: string; state?: string };
        if (body.url === undefined || body.state === undefined || body.state === "") {
            throw new Error(`${vendor} subscription login returned an incomplete device flow`);
        }
        return { url: body.url, code: body.user_code ?? "", state: body.state, flow: "device" };
    };

    // The proxy's own redirect sign-ins, Google's and Codex's: the browser is sent to a loopback port nothing here binds.
    // The route arms a watch for it on the owner's own machines (translator.routes.ts, loopback-bridge.ts); anywhere else
    // it dead-ends in the address bar and the user pastes that URL. Either way `complete` posts it back, and the proxy
    // reports the attempt on `/oauth/status`. No device flow exists for Google.
    const connectRedirect = async (provider: "antigravity" | "codex", label: string): Promise<TranslatorLogin> => {
        const response = await fetchFn(`${managementUrl}/oauth/auth-url?provider=${provider}`, { headers: auth }).catch(async (err: unknown) => {
            throw await unreachable(err);
        });
        if (!response.ok) {
            throw new Error(`${label} sign-in failed to start (${response.status})`);
        }
        const body = (await response.json()) as { url?: string; state?: string };
        if (body.url === undefined || body.state === undefined || body.state === "") {
            throw new Error(`${label} sign-in returned no authorization URL`);
        }
        return { url: body.url, code: "", state: body.state, flow: "redirect" };
    };

    // Takes a credential out of the proxy's rotation and leaves it on the row to be seen; the switch persists into the
    // credential file, so a restart keeps it benched. Rejects when the proxy did not take it, so nothing reports it out.
    const bench = async (name: string): Promise<void> => {
        const response = await fetchFn(`${managementUrl}/credentials/status`, {
            method: "PATCH",
            headers: { ...auth, "content-type": "application/json" },
            body: JSON.stringify({ name, disabled: true }),
        }).catch(async (err: unknown) => {
            throw await unreachable(err);
        });
        if (!response.ok) {
            throw new Error(`The translator refused to bench ${name} (${response.status}).`);
        }
    };

    // The proxy's listing plus any credential in the auth dir it has not picked up yet. A sign-in has to judge the file
    // it just wrote, and the listing can lag that write by a beat — long enough for the credential to be filed, read as
    // healthy, and start catching turns before anything has looked at it.
    const listedAndOnDisk = async (): Promise<TranslatorAuthFile[]> => {
        const listed = await listFiles();
        const known = new Set(listed.flatMap((file) => (file.name === undefined ? [] : [file.name])));
        return [...listed, ...(await authFilesOnDisk(authDir)).filter((file) => file.name !== undefined && !known.has(file.name))];
    };

    // Credentials the proxy would still hand a turn to that can answer none. One already benched is excluded: it is not
    // news about this sign-in, and naming it would report the wrong account.
    const deadFiles = (files: readonly TranslatorAuthFile[], provider: KeyedProvider): (TranslatorAuthFile & { readonly name: string })[] =>
        providerFiles(files, provider).filter((file) => projectless(provider, file) && file.disabled !== true);

    // Hands a pasted redirect URL to the proxy, which matches it to the pending login and resumes the exchange;
    // surfaces the proxy's own rejection message.
    const complete = async (input: { provider: KeyedProvider; redirectUrl: string; state: string }): Promise<void> => {
        const response = await fetchFn(`${managementUrl}/oauth/callback`, {
            method: "POST",
            headers: { ...auth, "content-type": "application/json" },
            body: JSON.stringify({ provider: CLIPROXY_PROVIDER[input.provider], redirect_url: input.redirectUrl, state: input.state }),
        }).catch(async (err: unknown) => {
            throw await unreachable(err);
        });
        if (!response.ok) {
            const reason = ((await response.json().catch(() => undefined)) as { error?: string } | undefined)?.error;
            throw new Error(reason ?? `Sign-in could not be completed (${response.status})`);
        }
        // The proxy answers this call OK for a credential it saved without a project, so the sign-in is only finished
        // once the file it wrote can serve a turn. Benched rather than deleted: the row is how the user sees which
        // account to fix, and a re-sign-in overwrites it.
        const dead = deadFiles(await listedAndOnDisk(), input.provider);
        if (dead.length > 0) {
            // The sign-in's own error is the report; a bench that fails here is retried and logged by benchUnusable.
            await Promise.allSettled(dead.map((file) => bench(file.name)));
            throw new Error(noProjectSignIn(dead[0]?.email));
        }
    };

    let codexChild: ChildProcess | undefined;
    let codexLogin: { state: string; status: TranslatorStatus } | undefined;
    const endCodexLogin = (why: string): void => {
        if (codexLogin?.status.status === "wait") {
            codexLogin.status = { status: "error", error: why };
        }
        codexChild?.kill("SIGTERM");
        codexChild = undefined;
    };
    // Codex has two sign-ins. The redirect one sends the browser to http://localhost:1455/auth/callback and is asked for
    // only where someone of the owner's watches that address (the route decides); it is the proxy's, like Google's.
    // Otherwise the device login, which finishes remotely: `--codex-device-login` as a subprocess, parsing its URL and
    // code. Either way a new connect retires the prior device child.
    const connectCodex = async (redirect: boolean): Promise<TranslatorLogin> => {
        // The same binary the supervised proxy runs. Resolved before the prior child is retired, so of two connects at once
        // the later always ends the earlier one's child.
        const binary = redirect ? undefined : ((await engineBinary("translator")) ?? "cli-proxy-api");
        endCodexLogin("This sign-in was replaced by a newer attempt.");
        if (binary === undefined) {
            return await connectRedirect("codex", "ChatGPT");
        }
        return new Promise((resolve, reject) => {
            const login = { state: `codex-${randomUUID()}`, status: { status: "wait" } as TranslatorStatus };
            codexLogin = login;
            const child = spawnFn(binary, ["--codex-device-login", "--no-browser", "--config", configPath], {
                stdio: ["ignore", "pipe", "pipe"],
                env: { ...process.env, ...workloadStamp(DAEMON_OWNER) },
            });
            codexChild = child;
            let buffer = "";
            let url: string | undefined;
            let code: string | undefined;
            let settled = false;
            const onData = (chunk: Buffer): void => {
                buffer += chunk.toString();
                url = buffer.match(/Codex device URL:\s*(\S+)/)?.[1] ?? url;
                // Whole only once something follows it: a chunk may end inside the code.
                code = buffer.match(/Codex device code:\s*(\S+)\s/)?.[1] ?? code;
                if (!settled && url !== undefined && code !== undefined) {
                    settled = true;
                    // The subprocess polls to completion itself; no handshake is left for the UI to resume.
                    resolve({ url, code, state: login.state, flow: "device" });
                }
            };
            child.stdout.on("data", onData);
            child.stderr.on("data", onData);
            child.on("error", (error) => {
                login.status = {
                    status: "error",
                    error: (error as NodeJS.ErrnoException).code === "ENOENT" ? TRANSLATOR_BINARY_MISSING : errorMessage(error),
                };
                if (!settled) {
                    settled = true;
                    // ENOENT means a core image with no cli-proxy-api; reported as the fixable, named error.
                    reject((error as NodeJS.ErrnoException).code === "ENOENT" ? new Error(TRANSLATOR_BINARY_MISSING) : error);
                }
            });
            child.on("exit", (exitCode) => {
                if (child === codexChild) {
                    codexChild = undefined;
                }
                if (login.status.status === "wait") {
                    login.status =
                        exitCode === 0
                            ? { status: "ok" }
                            : { status: "error", error: `ChatGPT sign-in ended before the account was connected (exit ${exitCode ?? "unknown"}).` };
                }
                // No code yet at exit: the flow failed. After: the poll finished; accounts has it.
                if (!settled) {
                    settled = true;
                    reject(new Error(`Codex device login exited (${exitCode}) before printing a code`));
                }
            });
        });
    };

    const status = async (provider: KeyedProvider, state: string): Promise<TranslatorStatus> => {
        // The device login is this daemon's own subprocess; a redirect one is the proxy's, read like any other below.
        if (provider === "codex" && codexLogin?.state === state) {
            return codexLogin.status;
        }
        const response = await fetchFn(`${managementUrl}/oauth/status?state=${encodeURIComponent(state)}`, { headers: auth }).catch(
            async (err: unknown) => {
                throw await unreachable(err);
            },
        );
        if (!response.ok) {
            throw new Error(`${providerLabel(provider)} sign-in status could not be read (${response.status})`);
        }
        const body = (await response.json()) as { status?: string; error?: string };
        if (body.status === "ok" || body.status === "wait") {
            return { status: body.status };
        }
        return { status: "error", error: body.error?.trim() || `${providerLabel(provider)} sign-in failed.` };
    };

    // Drops one account; the provider check stops a stale or cross-provider name from deleting the wrong credential. A
    // pending Codex login dies with any Codex disconnect, and the account's snapshot is dropped with it.
    const disconnect = async (provider: KeyedProvider, name: string): Promise<void> => {
        if (provider === "codex") {
            endCodexLogin("This ChatGPT sign-in was cancelled.");
        }
        const cliproxyProvider = CLIPROXY_PROVIDER[provider];
        for (const file of await listFiles()) {
            if (file.provider === cliproxyProvider && file.name === name) {
                // The proxy owns the delete; unanswering means nothing happened, and must not report success.
                const response = await fetchFn(`${managementUrl}/credentials?name=${encodeURIComponent(file.name)}`, {
                    method: "DELETE",
                    headers: auth,
                }).catch(async (err: unknown) => {
                    throw await unreachable(err);
                });
                if (!response.ok) {
                    throw new Error(`The translator refused to drop that account (${response.status}).`);
                }
            }
        }
    };

    // Readings live in the shared account-usage store, like a Claude account's, so a page load reads disk, not
    // upstream. A file needs `auth_index` (the proxy's handle) to count as readable.
    const readableFiles = (files: readonly TranslatorAuthFile[]): { provider: KeyedProvider; file: TranslatorAuthFile; name: string; key: string }[] =>
        KeyedProviderSchema.options
            .filter(reportsPlanLimits)
            .flatMap((provider) =>
                files.flatMap((file) =>
                    file.provider === CLIPROXY_PROVIDER[provider] && file.name !== undefined && file.auth_index !== undefined
                        ? [{ provider, file, name: file.name, key: usageKey(provider, file.name) }]
                        : [],
                ),
            );

    const resetQuota = quotaReset(fetchFn, managementUrl, auth);

    // The accounts waiting on their owner's verification, kept past the proxy's own bench (translator-verification.ts).
    const verification = createAccountVerification({
        fetchFn,
        managementUrl,
        managementToken: managementKey,
        resetQuota,
        file: params.verificationPath === undefined ? undefined : verificationLedgerFile(params.verificationPath),
    });

    // Accounts waiting on their owner are read first: a re-read on the way back from the verify page settles them soonest.
    const headroom: HeadroomSource = {
        targets: async () => {
            // Every reading goes through the proxy: while it is down there is nothing to read them with, and its start
            // reads them (startTranslator's warm-up).
            if (params.running?.() === false) {
                return [];
            }
            const [files, awaiting] = await Promise.all([listFiles(), verification.awaiting()]);
            const waits = (name: string): number => (awaiting[name] === undefined ? 1 : 0);
            return readableFiles(files)
                .toSorted((one, other) => waits(one.name) - waits(other.name))
                .map((entry) => ({
                key: entry.key,
                provider: entry.provider,
                // Each provider's reader names every pool its endpoint publishes, and the proxy knows what this credential
                // serves: a model the reading covers with no pool is said, never read as covered.
                whole: true,
                served: async () => meteredModels(entry.provider, await credentialModels(fetchFn, managementUrl, auth, entry.name)),
                read: async () => {
                    const [read, account] = await Promise.all([
                        fetchTranslatorUsage({
                            fetchFn,
                            managementUrl,
                            managementToken: managementKey,
                            provider: entry.provider,
                            file: entry.file,
                            watch: params.answers,
                        }),
                        entry.provider === "gemini" ? verification.settle({ ...entry.file, name: entry.name }) : undefined,
                    ]);
                    if (!("usage" in read)) {
                        return { groups: [], failure: read.failure };
                    }
                    const stale = staleBench(entry.file, read.usage);
                    if (stale !== undefined) {
                        await resetQuota(stale);
                    }
                    return account?.freeTier === undefined ? read.usage : { ...read.usage, freeTier: account.freeTier };
                },
            }));
        },
    };

    // Every credential the proxy would still hand a turn to that cannot answer one. Runs at boot and on every read of
    // the account list, so one that got past its own sign-in (a listing that lagged the write, a bench the proxy had
    // not loaded yet) is out of the rotation by the time anyone looks at the list it appeared on.
    const benchUnusable = async (): Promise<string[]> => {
        const files = await listFiles();
        const dead = KeyedProviderSchema.options.flatMap((provider) => deadFiles(files, provider));
        await Promise.all(dead.map((file) => bench(file.name)));
        return dead.map((file) => file.name);
    };

    // What keeps this credential from serving a turn, if anything. A missing project outranks the proxy's own verdict:
    // the proxy reports such a file as active, and a bench with no instant is exactly what it is, since no wait fixes
    // it. No `until`, so the serviceability rule reads it as blocked rather than promising a reopen. An owner the
    // provider is waiting on outranks the proxy's verdict too (translator-verification.ts).
    const benched = (provider: KeyedProvider, file: TranslatorAuthFile, awaiting: AwaitingVerification | undefined): ReturnType<typeof authFileCooling> =>
        projectless(provider, file) ? { reason: NO_PROJECT_REASON } : verification.over(file, authFileCooling(file), awaiting);

    return {
        accounts: async () => {
            const [files, stored, awaiting] = await Promise.all([listFiles(), usageStore.read(), verification.awaiting()]);
            await verification.keepProxyAsks(files, awaiting);
            const routedNames = KeyedProviderSchema.options.flatMap((provider) => providerFiles(files, provider).map((file) => file.name));
            const lists = await credentialLists.of(routedNames);
            const of = (provider: KeyedProvider) =>
                providerAccountRows(provider, providerFiles(files, provider), (file) => ({
                    usage: stored[usageKey(provider, file.name)],
                    cooling: benched(provider, file, awaiting[file.name]),
                    models: lists.get(file.name),
                }));
            return Object.fromEntries(KeyedProviderSchema.options.map((provider) => [provider, of(provider)])) as TranslatorAccounts;
        },
        headroom,
        sharedUsageKey: async (provider) => {
            const files = providerFiles(await listFiles(), provider);
            return files.length === 1 && files[0] !== undefined ? usageKey(provider, files[0].name) : undefined;
        },
        benchUnusable,
        pinAccounts: pinning.pin,
        accountPrefix: pinning.prefixOf,
        connect: (provider, options) =>
            provider === "grok" || provider === "kimi"
                ? connectDevice(provider)
                : provider === "gemini"
                  ? connectRedirect("antigravity", "Google")
                  : connectCodex(options?.redirect === true),
        status,
        complete,
        disconnect,
        models: (provider) => tableModels({ fetchFn, managementUrl, managementToken: managementKey }, provider),
        contextWindow: translatorWindows({ fetchFn, managementUrl, managementToken: managementKey, listFiles }).of,
        planModels: async (provider) => [...new Set([...(await credentialLists.of(enabledNames(await listFiles(), provider))).values()].flat())],
        recheckModels: (name) => credentialLists.recheck(name),
        refuseModel: credentialLists.refused,
        refusedModels: async (provider) => credentialLists.withdrawn(enabledNames(await listFiles(), provider)),
        forgetRefusedModels: () => credentialLists.forgetRefused(),
        retiredModels: async (provider) => retiredIn(await usageStore.read(), usageKey(provider, "")),
        verificationWanted: verification.wanted,
        checkVerification: async (provider, name) => {
            const file = providerFiles(await listFiles(), provider).find((entry) => entry.name === name);
            // Only Google asks an account's owner, so only it can be asked back.
            return file === undefined ? undefined : provider === "gemini" ? (await verification.settle(file)).verification : "unanswered";
        },
        putEndpoints: endpointsPut(fetchFn, managementUrl, auth),
    };
};
