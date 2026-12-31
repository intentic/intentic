import { randomBytes } from "node:crypto";
import type { Logger } from "pino";
import { within } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { ProcessIdentity } from "@intentic/base/proc-stat";
import { connectHolder, type HolderEvents, type HolderLink, startHolder } from "../../../agent/run/held/holder-client.js";
import { type DoorRelay, startDoorRelay, throughRelay } from "../../../agent/run/held/relay/door-relay.js";
import { DAEMON_OWNER } from "../../../seams/workload-stamp.js";
import { killIdentity, stillRuns } from "../../../sessions/held-files.js";
import type { OpenCodeMcpServer } from "../opencode-mcp.js";
import { credentialOf, LISTENING, SERVE_ARGS, type ServedServer, type ServeRequest, spawnOpencodeServe, tail } from "../opencode-serve.js";
import { cutSessions } from "./left-sessions.js";
import {
    authFileIn,
    binaryPath,
    endServer,
    holderSocketIn,
    newServerDir,
    programOf,
    readServerRecord,
    removeServer,
    type ServerRecord,
    writeAuthFile,
    writeServerRecord,
} from "./server-record.js";

// THE SHARED SERVER, OUTLIVING THE DAEMON. It runs under a holder (_sandbox/run-holder), as a held agent does: a session of
// its own, its output in files, ended after ten minutes with no daemon to hear it. The next daemon finds it by its record
// and uses it instead of starting another, once it is known to be the same program and to answer.

/** What a turn's tape reads the server's events with (session-tape.ts), and what the turn's record names it by. */
export interface Tapped {
    readonly url: string;
    readonly auth: string;
    readonly holder: ProcessIdentity;
    readonly relay?: DoorRelay | undefined;
    // The runs of the turns that go on with it over a restart, for whoever asks whether the server may go.
    readonly turns: Set<string>;
}

/** A server held outside the daemon; one that is not has no `tapped`, and its turns end with the daemon. */
export interface HeldServer extends ServedServer {
    readonly tapped?: Tapped;
    readonly held?: Holding;
}

// The server's own folder, the two processes it is, and what its sessions reach the daemon's own tools through.
interface Holding {
    readonly dir: string;
    readonly holder: ProcessIdentity;
    readonly agent: ProcessIdentity;
    readonly relay?: DoorRelay | undefined;
}

/** Where a server outlives the daemon: what says so, and the address its sessions reach the daemon's own tools at. */
export interface HeldServers {
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly door: string;
}

/** What a server was configured with at its start, which the daemon after this one is told by its record. */
export type ServerFacts = Pick<ServerRecord, "shielded" | "geminiModels" | "routes" | "providers">;

const BOOT_TIMEOUT_MS = 60_000;

/** The server behind a holder this daemon is connected to; `heard` is told what it prints. */
const linked = async ({ dir, holder, agent, relay }: Holding, from: (link: HolderLink) => number, heard: (text: string) => void) => {
    let running = true;
    let output = "";
    const over = Promise.withResolvers<string>();
    const ended = (how: string): void => {
        running = false;
        killIdentity(relay);
        over.resolve(`OpenCode's server exited (${how}).${tail(output)}`);
        // what it left is the next start's to clear where this could not
        void removeServer(dir).catch(() => undefined);
    };
    const print = (bytes: Buffer): void => {
        const text = bytes.toString("utf8");
        output = (output + text).slice(-4_000);
        heard(text);
    };
    const events: HolderEvents = {
        output: print,
        errors: print,
        exit: (code, signal) => ended(signal ?? `code ${String(code)}`),
        lost: () => ended("the program that held it went away"),
    };
    const link = await connectHolder(holderSocketIn(dir), events);
    link.attach(from(link));
    const kill = (signal: NodeJS.Signals): void => {
        if (!running) {
            return;
        }
        if (signal === "SIGKILL") {
            // The server goes with its holder, which nothing then has to pass the signal on.
            killIdentity(holder);
        } else {
            link.signal(signal);
        }
    };
    return { running: () => running, exited: over.promise, kill };
};

// A call of a session to one of the daemon's tools waits there while no daemon is, where it would fail to the model. Without
// one the server is as good, but for the calls a restart meets.
const relayTo = async ({ logger, door }: HeldServers): Promise<DoorRelay | undefined> => {
    try {
        return await startDoorRelay(door, DAEMON_OWNER, { class: "agentRuntime", spawnDepth: 0 });
    } catch (error) {
        logger.warn({ err: error }, "opencode: what its sessions would reach the daemon's tools through did not start, so a call to one that a restart meets fails");
        return undefined;
    }
};

/** A turn's MCP servers as its session reaches them: the daemon's own through the server's relay, where it has one. */
export const reachedThrough = (relay: DoorRelay | undefined, servers: readonly OpenCodeMcpServer[]): readonly OpenCodeMcpServer[] => {
    if (relay === undefined || !stillRuns(relay)) {
        return servers;
    }
    const reached = throughRelay(servers.map(({ name, config }) => ({ name, url: config.url })), relay.origin);
    return servers.map((server, at) => ({ ...server, config: { ...server.config, url: reached[at]?.url ?? server.config.url } }));
};

/**
 * Starts `opencode serve` as spawnOpencodeServe does, but held outside the daemon. A holder that does not start leaves the
 * server under the daemon as before; a server that does not is the same failure either way.
 */
export const spawnHeldServe =
    (held: HeldServers) =>
    async (request: ServeRequest): Promise<HeldServer> => {
        const { binary, env, timeoutMs = BOOT_TIMEOUT_MS } = request;
        const dir = await newServerDir();
        const password = randomBytes(24).toString("base64url");
        const { authorization } = credentialOf(password);
        let started: Omit<Holding, "dir">;
        try {
            const command = await binaryPath(binary);
            if (command === undefined) {
                throw new Error(`${binary} is not on PATH`);
            }
            await writeAuthFile(dir, authorization);
            started = await startHolder(
                { class: "agentRuntime", spawnDepth: 0 },
                { logs: dir, socket: holderSocketIn(dir), command, args: [...SERVE_ARGS], env: { ...process.env, ...env, OPENCODE_SERVER_PASSWORD: password } },
            );
        } catch (error) {
            held.logger.warn({ err: error }, "opencode: no holder started, so the server runs under the daemon as before and its turns end with it");
            await removeServer(dir).catch(() => undefined);
            return spawnOpencodeServe(request);
        }
        const holding: Holding = { dir, ...started, relay: await relayTo(held) };
        const url = Promise.withResolvers<string>();
        let said = "";
        const served = await linked(holding, () => 0, (text) => {
            said += text;
            const found = LISTENING.exec(said)?.[1];
            if (found !== undefined) {
                url.resolve(found);
            }
        });
        void served.exited.then((summary) => url.reject(new Error(summary.replace("OpenCode's server exited", "OpenCode exited before it was ready"))));
        const at = await within(url.promise, timeoutMs, undefined);
        if (at === undefined) {
            served.kill("SIGKILL");
            throw new Error(`OpenCode did not start within ${String(Math.round(timeoutMs / 1000))}s.${tail(said)}`);
        }
        return { ...served, url: at, headers: { authorization }, held: holding, tapped: { url: at, auth: authFileIn(dir), holder: holding.holder, relay: holding.relay, turns: new Set() } };
    };

/** Names a started server on disk for the daemon after this one, with what it was configured with. */
export const recordServer = async (server: HeldServer, facts: ServerFacts, command: string): Promise<void> => {
    const { held, url, headers } = server;
    const authorization = headers["authorization"];
    if (held === undefined || authorization === undefined) {
        return;
    }
    const program = await programOf(command);
    if (program === undefined) {
        throw new Error(`${command} is not there any more`);
    }
    await writeServerRecord({ v: 1, ...held, url, authorization, program, ...facts });
};

export interface LeftServer {
    readonly server: HeldServer;
    readonly holder: ProcessIdentity;
    readonly facts: ServerFacts;
    // What was at work on it for turns this daemon may go on with (left-sessions.ts cutSessions).
    readonly sessions: readonly string[];
}

/**
 * The server an earlier daemon left, where this one may use it: the same program, still held, with a cut turn's session on
 * it. One it may not use is ended here, with a word why, before another is started in its place.
 */
export const leftServer = async (command: string, logger: Pick<Logger, "info">): Promise<LeftServer | undefined> => {
    const record = await readServerRecord();
    if (record === undefined) {
        return undefined;
    }
    const not = async (why: string): Promise<undefined> => {
        logger.info({ why, url: record.url }, "opencode: the server an earlier daemon left was not gone on with, so it is ended and its turns are recovered as before");
        await endServer(record);
        return undefined;
    };
    if (!stillRuns(record.holder) || !stillRuns(record.agent)) {
        return not("it is not running any more");
    }
    if ((await programOf(command)) !== record.program) {
        return not("OpenCode moved to another version meanwhile");
    }
    if (record.relay !== undefined && !stillRuns(record.relay)) {
        return not("what its sessions reach the daemon's tools through is not running any more");
    }
    const sessions = await cutSessions(record.holder);
    if (sessions.length === 0) {
        return not("no turn was cut with work on it");
    }
    try {
        const { dir, url, authorization, holder, agent, relay, shielded, geminiModels, routes, providers } = record;
        const served = await linked({ dir, holder, agent, relay }, (link) => link.said, () => undefined);
        return {
            server: { ...served, url, headers: { authorization }, held: { dir, holder, agent, relay }, tapped: { url, auth: authFileIn(dir), holder, relay, turns: new Set() } },
            holder,
            facts: { shielded, geminiModels, routes, providers },
            sessions,
        };
    } catch (error) {
        return not(errorMessage(error));
    }
};
