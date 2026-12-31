import { OPENCODE_GEMINI_PROVIDER } from "@intentic/sandbox-contract/models/provider-specs";
import { dirname, isAbsolute, join } from "node:path";
import { within } from "@intentic/base/async";
import { OpenCode, type OpenCodeClient } from "@opencode/client";
import type { Logger } from "pino";
import { engineBinary } from "../../engines/engine-resolve.js";
import { DAEMON_OWNER, WORKLOAD_ENV } from "../../seams/workload-stamp.js";
import { geminiProviderConfig, OPENCODE_LOCKDOWN_ENV, type OpenCodeConfig, type OpenCodeGeminiConfig, serverConfig, variantOf, xaiProviderConfig } from "./opencode-config.js";
import { BUILTIN_SKILLS_ROOT, loadedSkillsRoot } from "../../store/loaded-skills.js";
import { createXaiCatalog, openCodeCredentials, readXaiUsage, removeCredentials } from "./opencode-credentials.js";
import { type OpenCodeEvents, type OpenCodeListener, openEventStream } from "./opencode-events.js";
import { FORM_UNRENDERABLE } from "./opencode-forms.js";
import type { OpenCodeMcpServer } from "./opencode-mcp.js";
import { mcpHolds } from "./mcp/opencode-mcp-holds.js";
import { permissionAnswers, permissionAskOf, type SessionJudge, type SessionJudges } from "./opencode-permissions.js";
import { type IdleStop, idleStop, type ServedServer, type SpawnServer, spawnOpencodeServe, waitForExit } from "./opencode-serve.js";
import { cancelForm } from "./opencode-turn.js";
import { type HeldServer, type HeldServers, type LeftServer, leftServer, reachedThrough, recordServer, type ServerFacts, spawnHeldServe, type Tapped } from "./held/held-server.js";
import { type LeftSessions, leftSessions } from "./held/left-sessions.js";
import { readServerRecord } from "./held/server-record.js";
import { sessionDoor } from "./held/session-door.js";
import { shellHost } from "./shell/opencode-shell.js";
import { skillTracker } from "./skills/opencode-skills.js";
import { type OpenCodeRouteEntry, ROUTE_ID_PREFIX, routeLabelOf, routeProviderConfig, routeSignature } from "./hosted/opencode-routes.js";
import { opt } from "../../opt.js";
import type { AnswerWatch } from "../../usage/drift/answer-vocabulary.js";
import type { HeadroomReading } from "../../usage/headroom.js";
import { OPENCODE_XAI_PROVIDER, SEED_XAI_MODELS, XAI_BASE } from "./xai-models.js";

// Shared OpenCode runtime: one warm `opencode serve` per container plus its client, used by turn adapters and the Grok
// auth routes. Its providers are credentialed two ways: xai is OpenCode's own OAuth sign-in; gemini's credential is the
// translator's (OpenAI-compatible endpoint), and every hosted route's is the daemon's (opencode-routes.ts), so
// `connected` answers only for xai.
export interface OpenCodeLease {
    readonly client: OpenCodeClient;
    // The server's event stream, which every turn on it shares: a listener hears every session's events and picks its own.
    readonly listen: (listener: OpenCodeListener) => () => void;
    // Held through setup and cleanup, not just while a session has a permission judge; idempotent.
    readonly release: () => void;
    // The server where it outlives the daemon, for a turn that is to go on over a restart (held/held-session.ts).
    readonly tapped?: Tapped;
    // Reads back and answers what the judged sessions asked while nobody heard.
    readonly reread?: () => Promise<void>;
    // Ends what a session is still doing for a turn an earlier daemon was cut with, before another turn speaks to it.
    readonly alone?: (sessionId: string) => Promise<void>;
}

export interface OpenCodeService {
    // Ensures the server is up and returns its client (lazy: the first turn or auth call boots it).
    readonly client: () => Promise<OpenCodeClient>;
    // A turn's client, with Google registrations refreshed once the server is idle. Held until the turn's cleanup ends,
    // including helpers and turns with no permission judge, so a later acquisition cannot restart their server. Given the
    // directory the turn runs in (its OpenCode location), a skill added or removed since that directory's last turn is
    // listed there before the lease is handed over (skills/opencode-skills.ts).
    readonly acquire: (model: { readonly providerID: string; readonly modelID?: string }, directory?: string) => Promise<OpenCodeLease>;
    // Shuts the server down; idempotent, and leaves the service able to boot a fresh one. The daemon calls it on its
    // own shutdown, and the service itself once the server has sat idle for OPENCODE_IDLE_STOP_MS (2026-10-05).
    readonly stop: () => Promise<void>;
    // Mounts a turn's MCP servers on its directory and returns their release, which the turn owes once it ends. A server
    // OpenCode could not reach is left out rather than failing the turn. `goesOn`: a turn an earlier daemon mounted them for.
    readonly mount: (directory: string, servers: readonly OpenCodeMcpServer[], goesOn?: boolean) => Promise<() => Promise<void>>;
    // Where a turn registers who answers its sessions' permission asks, which this server's event stream reads.
    readonly judges: SessionJudges;
    // Whether a provider (e.g. "xai") holds an OAuth sign-in, read where OpenCode keeps it, without booting the server.
    readonly connected: (providerID: string) => Promise<boolean>;
    // Whether OpenCode still holds this session (resume pre-flight, as every other provider has); false on a lost
    // session, a rejection when the server could not be asked, since the probe's caller resumes rather than guessing.
    readonly sessionExists: (sessionId: string) => Promise<boolean>;
    // xAI's model catalog plus a default id, always non-empty: live discovery with the OAuth token, else the last
    // persisted catalog, else the compile-time seed. Cached briefly, but never the seed, so a freshened token is
    // retried on the next read.
    // Each model names the reasoning tiers xAI takes for it (xai-models.ts), where it takes any.
    readonly xaiModels: () => Promise<{ models: { id: string; label: string; efforts?: string[] }[]; default: string }>;
    // Persists the models xAI named valid in a "Did you mean" rejection as the last-known-good catalog; works even when
    // REST discovery rejects the token. No-op for an empty/media-only list.
    readonly recordModels: (ids: string[]) => Promise<void>;
    // What the xAI sign-in has left of its plan, asked of xAI with the token OpenCode holds, without booting the server.
    readonly xaiUsage: (watch: AnswerWatch) => Promise<HeadroomReading>;
    // Signs a provider out: OpenCode's credentials for it, the legacy auth file, and the persisted catalog. This instance
    // is Grok-only.
    readonly disconnect: (providerID: string) => Promise<void>;
    // Whether the running server's providers are routed the way the privacy shield now wants. Provider config is fixed
    // at spawn, so a server booted before the shield changed is restarted here once no turn is using it; false only
    // while a server booted unshielded is still busy and the shield now wants it shielded.
    readonly shielded: () => Promise<boolean>;
    // The variant a turn's effort names on one model of the running server, as its config declared it: undefined where
    // the model declares no such tier (or no server runs), since OpenCode refuses a variant a model lacks.
    readonly variant: (providerID: string, modelID: string, effort: string | undefined) => string | undefined;
    // The sessions an earlier daemon left at work, once the server they are on is in use here; absent where servers end with
    // their daemon.
    readonly left?: () => Promise<LeftSessions | undefined>;
}

// How long `opencode serve` may sit with no turn, no session judge and no call before it is stopped; the next turn boots
// it again in a second. Before this it ran from the first Grok or Gemini turn to the daemon's end.
const OPENCODE_IDLE_STOP_MS = 30 * 60_000;

// A stop that could not finish is retried by the next acquisition (finishStopping), so nothing waits on this one.
const ignored = (): void => undefined;

type GeminiModels = Awaited<ReturnType<OpenCodeGeminiConfig["models"]>>;

// A refresh must not park every acquisition behind an unresponsive translator, before a turn has a watchdog.
const CATALOG_TIMEOUT_MS = 5_000;
const readCatalog = async <T>(read: (() => Promise<T>) | undefined): Promise<T | undefined> => {
    try {
        return read === undefined ? undefined : await within(read(), CATALOG_TIMEOUT_MS, undefined);
    } catch {
        // a catalog that can't be read now leaves the server on the one it booted with, or none
        return undefined;
    }
};

// Every provider the server is configured with. Behind the privacy shield each sends to its gateway, which forwards where
// it would have gone; `shielded` says whether any does.
const providersFor = async (input: {
    readonly route: ((provider: string, upstream: string) => Promise<string | undefined>) | undefined;
    readonly gemini: OpenCodeGeminiConfig | undefined;
    readonly geminiModels: GeminiModels;
    readonly storeOptOut: readonly string[];
    readonly hosted: readonly OpenCodeRouteEntry[];
}): Promise<{ readonly providers: NonNullable<OpenCodeConfig["providers"]>; readonly shielded: boolean }> => {
    const { route, gemini } = input;
    const xaiGateway = await route?.("grok", XAI_BASE);
    // Google's requests go to the translator gateway's address where one is minted, and that is what the shield stands before.
    const geminiBase = gemini?.gateway === undefined ? gemini?.baseUrl : await gemini.gateway();
    const geminiGateway = geminiBase === undefined ? undefined : await route?.("gemini", geminiBase);
    const routed = await Promise.all(input.hosted.map(async (entry) => ({ ...entry, ...opt("gateway", await route?.(entry.shield, entry.base)) })));
    const geminiConfig = gemini === undefined ? gemini : { ...gemini, baseUrl: geminiGateway ?? geminiBase ?? gemini.baseUrl };
    return {
        providers: {
            ...xaiProviderConfig(input.storeOptOut, xaiGateway),
            ...geminiProviderConfig(geminiConfig, input.geminiModels),
            ...routeProviderConfig(routed),
        },
        shielded: xaiGateway !== undefined || geminiGateway !== undefined || routed.some((entry) => entry.gateway !== undefined),
    };
};

// A lease on a booted server, held in `idle` until the turn lets go; letting go twice counts once.
const leaseOn = (booted: Booted, idle: IdleStop, standing: (client: OpenCodeClient) => () => Promise<void>): OpenCodeLease => {
    let released = false;
    return {
        client: booted.client,
        listen: booted.events.listen,
        reread: standing(booted.client),
        ...opt("tapped", booted.tapped),
        ...opt("alone", booted.left?.alone),
        release: () => {
            if (!released) {
                released = true;
                idle.letGo();
            }
        },
    };
};

// Whether a hosted turn's acquisition restarts the server onto the routes it just read: when they changed and nothing
// else runs on it. Busy, a turn whose provider or model the running server lacks is refused rather than sent where
// OpenCode would answer that it knows no such model; one the server already holds runs as it is.
const restartsForRoutes = (
    latest: readonly OpenCodeRouteEntry[],
    booted: readonly OpenCodeRouteEntry[],
    model: { readonly providerID: string; readonly modelID?: string },
    idle: boolean,
): boolean => {
    if (routeSignature(latest) === routeSignature(booted)) {
        return false;
    }
    if (idle) {
        return true;
    }
    const held = booted.find((entry) => entry.id === model.providerID);
    if (held === undefined || (model.modelID !== undefined && !held.models.some((row) => row.id === model.modelID))) {
        throw new Error(`${openCodeBackendLabel(model.providerID)}'s connection changed while OpenCode's shared server was running other turns. Send again once they finish.`);
    }
    return false;
};

// What a boot is told of the catalogs an acquisition already read, so it does not read them a second time.
interface KnownCatalogs {
    readonly gemini?: GeminiModels;
    readonly routes?: readonly OpenCodeRouteEntry[];
}

// Provider registration depends on membership, capabilities, reasoning tiers and token limits, not the discovery order or
// the catalog's default.
const geminiModelSignature = (models: GeminiModels): string =>
    JSON.stringify(
        [...models]
            .sort((a, b) => a.id.localeCompare(b.id))
            .map(({ id, inputModalities, efforts, contextWindow, outputLimit }) => [id, [...inputModalities].sort(), [...(efforts ?? [])], contextWindow ?? 0, outputLimit ?? 0]),
    );

// What a failure sentence calls the backend: one opencode serve drives every provider, so a Gemini or hosted turn is the
// Grok adapter with a different providerID. Keyed off OpenCode's provider id, since that's what the turn actually carries.
export const openCodeBackendLabel = (providerID: string): string =>
    providerID === OPENCODE_GEMINI_PROVIDER ? "Google" : (routeLabelOf(providerID) ?? "Grok");

// One booted server: its client, its event stream, the process behind them, and what it was configured with at spawn.
interface Booted {
    readonly client: OpenCodeClient;
    readonly events: OpenCodeEvents;
    readonly server: ServedServer;
    // Whether it was booted behind the privacy shield's gateway.
    readonly shielded: boolean;
    readonly geminiModels: GeminiModels;
    readonly routes: readonly OpenCodeRouteEntry[];
    // Which decide what variant a turn's effort can name.
    readonly providers: NonNullable<OpenCodeConfig["providers"]>;
    // Set where the daemon after this one would find it.
    readonly tapped?: Tapped;
    // Set where an earlier daemon started it.
    readonly left?: LeftSessions;
}

// Options bag rather than more positionals, so a production option never has to land after the test's fetch-injection
// seam.
interface OpenCodeServiceOptions {
    readonly gemini?: OpenCodeGeminiConfig;
    readonly fetchImpl?: typeof fetch;
    readonly workspaceRoot?: string;
    // The skill directories OpenCode discovers skills in; absent defaults to the workspace's loaded skills and the built-ins.
    readonly skills?: readonly string[];
    // How long a turn waits for OpenCode to list a changed skill set (SKILL_SYNC_TIMEOUT_MS unless a test shortens it).
    readonly skillSyncMs?: number;
    // What starts `opencode serve`; the real spawn unless a test stands in for it.
    readonly spawnServer?: SpawnServer;
    // What talks to a started server; OpenCode's own client unless a test stands in for it.
    readonly makeClient?: (server: { readonly url: string; readonly headers: Readonly<Record<string, string>> }) => OpenCodeClient;
    // The privacy shield's gateway base URL for a provider's requests, or undefined while the shield is off.
    readonly route?: (provider: string, upstream: string) => Promise<string | undefined>;
    // Every route OpenCode could host now (opencode-routes.ts), each written into the server's config at spawn;
    // absent hosts none, as a test standing in for the daemon does.
    readonly routes?: () => Promise<readonly OpenCodeRouteEntry[]>;
    // Where the daemon's shell script and the socket it asks over live (shell/opencode-shell.ts); absent leaves OpenCode
    // its own shell, as a test standing in for the server does.
    readonly shellDir?: string;
    // Set where the server outlives the daemon, so its turns go on over a restart (held/); absent, it ends with it.
    readonly held?: HeldServers;
}

export const createOpenCodeService = (
    xdgDataHome: string,
    options: OpenCodeServiceOptions = {},
): OpenCodeService => {
    const {
        gemini,
        route,
        routes,
        fetchImpl = fetch,
        held,
        spawnServer = held === undefined ? spawnOpencodeServe : spawnHeldServe(held),
        // OpenCode expires idle HTTP connections. A fresh loopback connection keeps the next RPC from racing the
        // closure of a pooled socket. The event stream keeps its connection until the stream ends.
        makeClient = ({ url, headers }) => OpenCode.make({ baseUrl: url, headers: { ...headers, connection: "close" } }),
    } = options;
    const skillRoots = options.skills ?? (options.workspaceRoot === undefined ? undefined : [loadedSkillsRoot(options.workspaceRoot), BUILTIN_SKILLS_ROOT]);
    const skills = skillTracker(skillRoots, options.skillSyncMs);
    // When anything last used the server, and the timer that stops it once that is long enough ago.
    const idle = idleStop(
        OPENCODE_IDLE_STOP_MS,
        () => ({ booted: booting !== undefined, judges: sessionJudges.size + (running?.tapped?.turns.size ?? 0) + (door?.waiting() === true ? 1 : 0) }),
        () => void closeServer().then(ignored, ignored),
    );
    const opencodeDir = join(xdgDataHome, "opencode");
    const credentials = openCodeCredentials(opencodeDir);
    const xai = createXaiCatalog(opencodeDir, () => credentials.stored(OPENCODE_XAI_PROVIDER), fetchImpl);
    // Acquisitions run in order; leases protect setup, helpers and ungated turns as well as judged sessions.
    let acquisitions = Promise.resolve();
    let booting: Promise<Booted> | undefined;
    // Which boot is current: an exit or a lost stream from an older one must not forget its replacement.
    let generation = 0;
    let running: Booted | undefined;
    const sessionJudges = new Map<string, SessionJudge>();
    // Who speaks for a session no turn is registered for, where the server outlives the daemon (held/session-door.ts).
    const door = held === undefined ? undefined : sessionDoor(sessionJudges);
    const asks = permissionAnswers(sessionJudges, door);
    // The shell every session's commands run through, placed by session on the judges registered here.
    const shell = shellHost(options.shellDir, sessionJudges, door === undefined ? undefined : { door });
    // Looked for once: from the first boot on, the server on record is this daemon's own.
    let looked = false;

    // A server of this daemon's own, and what it was configured with.
    const start = async (command: string, known: KnownCatalogs): Promise<{ readonly server: HeldServer; readonly facts: ServerFacts }> => {
        // xAI stores request/response server-side by default; every known model opts out (xaiProviderConfig). Config is
        // fixed at spawn, so a self-healed model lacks the flag until the next restart.
        const storeOptOut = [...new Set([...SEED_XAI_MODELS, ...(await xai.persisted())])];
        // An acquisition hands over the exact catalog it compared, so a second discovery cannot race the refresh.
        const geminiModels = known.gemini ?? (await readCatalog(gemini?.models)) ?? [];
        const hosted = known.routes ?? (await readCatalog(routes)) ?? [];
        const { providers, shielded } = await providersFor({ route, gemini, geminiModels, storeOptOut, hosted });
        // The shells of the server before this one went with it.
        await shell.forget();
        const config = serverConfig(providers, await shell.path(), skillRoots);
        const server = await spawnServer({
            binary: command,
            env: {
                ...OPENCODE_LOCKDOWN_ENV,
                // Inline config is loaded last, so it outranks every config file a person or a repo could write.
                OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
                // Where OpenCode keeps its database (sessions and credentials), under the workspace's .intentic so it
                // survives a restart.
                XDG_DATA_HOME: xdgDataHome,
                // An `opencode` the server starts for itself is the same pinned one.
                ...(isAbsolute(command) ? { PATH: `${dirname(command)}:${process.env["PATH"] ?? ""}` } : {}),
                // Shared by every conversation, so the daemon's; stamped so a later boot ends one a dead daemon left
                // running (system/boot/generation-sweep.ts).
                [WORKLOAD_ENV]: DAEMON_OWNER,
            },
        });
        return { server, facts: { shielded, geminiModels, routes: hosted, providers } };
    };

    // Makes the server an earlier daemon left ready for its cut turns to be gone on with: whatever else is at work on it ends
    // first. Throws where something will not.
    const takeOver = async ({ server, holder }: LeftServer, client: OpenCodeClient, events: OpenCodeEvents, heard: (sessions: LeftSessions) => void): Promise<void> => {
        let ready = false;
        let stuck: string | undefined;
        const sessions = leftSessions({
            server: holder,
            client,
            events,
            door: door!,
            judged: (session) => sessionJudges.has(session),
            endServer: async (why) => {
                if (!ready) {
                    stuck ??= why;
                    return;
                }
                held?.logger.warn({ why }, "opencode: a cut turn's session would not end, so the server it is on is ended with every turn on it");
                server.kill("SIGKILL");
                await server.exited;
            },
        });
        heard(sessions);
        await sessions.endStrays();
        if (stuck !== undefined) {
            throw new Error(stuck);
        }
        ready = true;
    };

    const boot = async (known: KnownCatalogs = {}): Promise<Booted> => {
        const own = (generation += 1);
        const command = (await engineBinary("opencode")) ?? "opencode";
        const left = held === undefined || looked ? undefined : await leftServer(command, held.logger);
        looked = true;
        if (left !== undefined) {
            // Before its events are read: whatever they ask waits for its turn (session-door.ts), and its shells for the door.
            door?.expect(left.sessions);
            await shell.path();
        }
        const { server, facts } = left ?? (await start(command, known));
        let leftHere: LeftSessions | undefined;
        const discard = async (): Promise<void> => {
            server.kill("SIGTERM");
            await waitForExit(server).catch(ignored);
        };
        const client = makeClient(server);
        // Opened before the boot is handed to anyone, so no turn can prompt before its events have a reader.
        let opened: OpenCodeEvents | undefined;
        let events: OpenCodeEvents;
        try {
            events = opened = await openEventStream(client, {
                onEvent: (event) => {
                    leftHere?.heard(event);
                    const ask = permissionAskOf(event);
                    if (ask !== undefined) {
                        asks.answer(client, ask);
                    }
                },
                // A dropped stream is reopened only while this boot's server runs (a stopped one's stream is closed
                // first, so it never asks).
                alive: server.running,
                // An MCP server asking somebody no turn here speaks for (its turn just ended) would wait for ever.
                // One whose turn may still come back stands until it does, and is read then.
                onUnclaimedForm: (form, directory) => (door?.waiting() === true ? undefined : void cancelForm(client, form, FORM_UNRENDERABLE, directory).catch(ignored)),
                // An ask raised while the stream was down was never heard: the judged sessions' standing asks are
                // read back and answered.
                onResume: asks.standing(client),
                // A server whose stream is gone cannot tell any turn when it ends: the next acquisition boots afresh.
                ended: () => {
                    if (generation === own) {
                        void closeServer().then(ignored, ignored);
                    }
                },
            });
            await (left === undefined ? undefined : takeOver(left, client, events, (sessions) => (leftHere = sessions)));
        } catch (error) {
            // Closed first, so its end is not taken for this boot's server going.
            opened?.close();
            await discard();
            if (left === undefined || generation !== own) {
                throw error;
            }
            held?.logger.info({ err: error }, "opencode: the server an earlier daemon left could not be used, so it is ended and another is started");
            return boot(known);
        }
        // Stopped while it started (the daemon's shutdown, a privacy change): this server is nobody's, so it goes.
        if (generation !== own) {
            events.close();
            await discard();
            throw new Error("OpenCode was stopped while it was starting.");
        }
        void server.exited.then((summary) => {
            // A turn mid-prompt hears it now, rather than from its watchdog once the silence runs out.
            events.lose(new Error(summary));
            if (generation === own) {
                forget();
            }
        });
        running = { client, events, server, ...facts, ...opt("tapped", left === undefined ? await onRecord(server, facts, command) : server.tapped), ...opt("left", leftHere) };
        idle.rearm();
        return running;
    };

    // What the turns of a server of this daemon's go on with: nothing where the daemon after this one would not find it.
    const onRecord = async (server: HeldServer, facts: ServerFacts, command: string): Promise<Tapped | undefined> => {
        try {
            await recordServer(server, facts, command);
            return server.tapped;
        } catch (error) {
            held?.logger.warn({ err: error }, "opencode: the server could not be put on record, so its turns end with the daemon as before");
            return undefined;
        }
    };

    let stoppingServer: ServedServer | undefined;
    let stopping: Promise<void> | undefined;
    // A timed-out stop keeps its process: a later acquisition retries the exit wait rather than running two servers.
    const finishStopping = (): Promise<void> => {
        if (stoppingServer === undefined) {
            return Promise.resolve();
        }
        const server = stoppingServer;
        stopping ??= waitForExit(server)
            .then(() => {
                stoppingServer = undefined;
            })
            .finally(() => {
                stopping = undefined;
            });
        return stopping;
    };
    // Memoize the in-flight boot as well as the finished client. A failed boot stays retryable; a server that exited
    // or lost its stream has already been forgotten, so the next caller boots a fresh one.
    const ensure = async (known?: KnownCatalogs): Promise<Booted> => {
        idle.touch();
        await finishStopping();
        booting ??= retryableBoot(boot(known));
        return booting;
    };
    const mounts = mcpHolds(() => ensure());
    // Everything that belonged to the last server: its client, its stream and its mounted MCP clients.
    function forget(): void {
        idle.cancel();
        booting = undefined;
        skills.forget();
        running?.events.close();
        running = undefined;
        mounts.forget();
    }
    const closeServer = (): Promise<void> => {
        // Bumped first, so this server's own exit and lost stream are read as the old boot's.
        generation += 1;
        running?.server.kill("SIGTERM");
        stoppingServer ??= running?.server;
        forget();
        return finishStopping();
    };
    // A failed boot is forgotten so the next call tries again, but only while it is still the memoized one: a boot
    // stopped while starting fails after a later call has published its own, which must not be erased.
    // The attempt itself is what is memoized and what callers await, so its failure still reaches them.
    const retryableBoot = (attempt: Promise<Booted>): Promise<Booted> => {
        void attempt.then(undefined, () => {
            if (booting === attempt) {
                booting = undefined;
            }
        });
        return attempt;
    };
    // Restarts onto `next`, keeping what the running server already holds of whichever catalog this did not reread.
    const restart = (next: KnownCatalogs): Promise<Booted> => {
        const known: KnownCatalogs = { gemini: next.gemini ?? running?.geminiModels ?? [], routes: next.routes ?? running?.routes ?? [] };
        // Publish the replacement boot before yielding, so raw client probes also wait for this exact catalog.
        booting = retryableBoot(closeServer().then(() => boot(known)));
        return booting;
    };
    // Nothing but this acquisition holds the server, so restarting it strands no turn.
    const idleBut = (): boolean => idle.turns() === 1 && sessionJudges.size === 0 && door?.waiting() !== true;
    // The server a turn of this provider runs on. A hosted route's acquisition rereads the routes; Google's, Google's
    // catalog. A Grok turn waits on neither, and a newly listed model is registered by the next turn of its own provider
    // that finds the runtime idle.
    const serverFor = async (model: Parameters<OpenCodeService["acquire"]>[0]): Promise<Booted> => {
        if (model.providerID.startsWith(ROUTE_ID_PREFIX)) {
            const hosted = await readCatalog(routes);
            const booted = await ensure({ routes: hosted ?? [] });
            return hosted !== undefined && restartsForRoutes(hosted, booted.routes, model, idleBut()) ? await restart({ routes: hosted }) : booted;
        }
        if (model.providerID !== OPENCODE_GEMINI_PROVIDER) {
            return await ensure();
        }
        const latest = (await readCatalog(gemini?.models)) ?? [];
        // A failed first read already has its answer: do not wait on discovery a second time during boot.
        const booted = await ensure({ gemini: latest });
        if (latest.length > 0 && geminiModelSignature(latest) !== geminiModelSignature(booted.geminiModels)) {
            if (idleBut()) {
                return await restart({ gemini: latest });
            }
            if (model.modelID !== undefined && !booted.geminiModels.some((row) => row.id === model.modelID)) {
                throw new Error(
                    `Google's model catalog has refreshed, but its shared runtime is still running other turns. Send again once they finish to use ${model.modelID}.`,
                );
            }
        }
        return booted;
    };
    const take = async (model: Parameters<OpenCodeService["acquire"]>[0], directory: string | undefined): Promise<OpenCodeLease> => {
        // Include this acquisition's asynchronous setup in its lifetime, including privacy-shield checks racing it.
        idle.hold();
        try {
            const booted = await serverFor(model);
            // The turn's directory lists the skills on disk before its prompt goes out (skills/opencode-skills.ts).
            return leaseOn(directory === undefined ? booted : await skills.sync(booted, directory, () => (idleBut() ? restart({}) : undefined)), idle, asks.standing);
        } catch (error) {
            idle.letGo();
            throw error;
        }
    };
    const acquire: OpenCodeService["acquire"] = (model, directory) => {
        const next = acquisitions.then(() => take(model, directory));
        // A refused acquisition must not poison the next turn's place in the queue.
        acquisitions = next.then(
            () => {},
            () => {},
        );
        return next;
    };

    return {
        client: async () => (await ensure()).client,
        acquire,
        stop: async () => {
            // The daemon after this one goes on with its turns.
            if ((running?.tapped?.turns.size ?? 0) > 0 || (running?.left !== undefined && door?.waiting() === true)) {
                return;
            }
            await closeServer();
            await shell.close();
        },
        mount: (directory, servers, goesOn) => mounts.mount(directory, reachedThrough(running?.tapped?.relay, servers), goesOn),
        judges: {
            register: (sessionId, judge) => {
                sessionJudges.set(sessionId, judge);
                door?.changed();
                idle.rearm();
            },
            release: (sessionId) => {
                sessionJudges.delete(sessionId);
                idle.rearm();
            },
        },
        ...opt("left", held === undefined ? undefined : async () => ((await readServerRecord()) === undefined ? undefined : (await ensure()).left)),
        connected: credentials.connected,
        sessionExists: async (sessionId) => {
            const { client } = await ensure();
            try {
                await client.session.get({ sessionID: sessionId });
                return true;
            } catch (error) {
                if ((error as { readonly name?: unknown }).name !== "SessionNotFoundError") {
                    throw error;
                }
            }
            // OpenCode 2 copies an OpenCode 1 history into its own tables in the background on its first boot; a session
            // missing while that runs is not lost, so the caller is told it could not be checked rather than that it is gone.
            const migration = await client.migration.v1.status();
            if (migration.status === "required" || migration.status === "running") {
                throw new Error("OpenCode is still moving its earlier sessions over. Send again in a moment.");
            }
            return false;
        },
        xaiModels: xai.models,
        variant: (providerID, modelID, effort) => variantOf(running?.providers ?? {}, providerID, modelID, effort),
        recordModels: xai.record,
        xaiUsage: (watch) => readXaiUsage(() => credentials.stored(OPENCODE_XAI_PROVIDER), fetchImpl, watch),
        disconnect: async (providerID) => {
            // The server holds the sign-in in its database and its memory alike; removing it there forgets both.
            const { client } = await ensure();
            await removeCredentials(client, providerID);
            await Promise.all([xai.forget(), credentials.forgetLegacy()]);
        },
        shielded: async () => {
            const wanted = (await route?.("grok", XAI_BASE)) !== undefined;
            if (running === undefined || running.shielded === wanted) {
                return true;
            }
            // Idle: the next turn boots routed the way the shield now wants. Judges cover legacy callers too.
            if (idle.turns() === 0 && sessionJudges.size === 0 && door?.waiting() !== true) {
                await closeServer();
                return true;
            }
            // Busy and still routed through the gateway the shield no longer needs: a plain relay, harmless.
            return !wanted;
        },
    };
};
