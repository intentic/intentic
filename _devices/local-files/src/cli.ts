#!/usr/bin/env bun
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { within } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { STATE_DIR } from "@intentic/constants";
import { createLocalOffice } from "@intentic/ext-onlyoffice/local-office";
import { createHostAgents, createSandboxLinks, type HostAgentsOptions } from "@intentic/host-agents";
import { STREAM_MUX_PATH } from "@intentic/sandbox-contract/protocol/stream-mux";
import { Archives } from "./archives/archives.js";
import { Asks } from "./asks.js";
import { controlChannel } from "./channel.js";
import { CHATGPT_TOOLS } from "./chatgpt/tools.js";
import { controlLine, type ControlEvent } from "./control.js";
import { DerivedTexts } from "./derived.js";
import { Grants } from "./grants.js";
import { ripgrepWith, searchToolsIn } from "./ripgrep.js";
import { AGENTS_BROWSER_PATH, createLocalFilesServer, unhurried } from "./server.js";
import { Watches } from "./watch.js";
import { windowSocketOf, windowSockets } from "./window-socket.js";

// intentic-files: started by the desktop app, one process for all its windows. It listens on a loopback port it picks,
// says which on stdout, and serves the folders the app grants on stdin until that stdin closes.
//
//   intentic-files serve --origin tauri://localhost --cache <dir> --office-page <dir> [--derived-cache <dir>]
//                        [--search-tools <dir>] [--agents-home <dir>] [--no-agents]
//   intentic-files version

declare const INTENTIC_AGENT_VERSION: string | undefined;

// Stamped at compile time (build-agent-binaries.sh); the working tree's sentinel otherwise.
const VERSION: string = typeof INTENTIC_AGENT_VERSION === `string` ? INTENTIC_AGENT_VERSION : `0.0.0`;

const log = (line: string): void => {
    process.stderr.write(`${line}\n`);
};

const say = (event: ControlEvent): void => {
    process.stdout.write(controlLine(event));
};

// The agents that run on this computer itself, served to the windows beside their folders: where their conversations
// are kept, how many turns run, said to the app each time that changes, and the app's browser they may ask for.
const agentsOfThisComputer = (home: string | undefined, browser: HostAgentsOptions[`browser`]) => {
    const agents = createHostAgents({
        home: home ?? join(homedir(), STATE_DIR, `host-agents`),
        browser,
        log: (line) => log(`[agents] ${line}`),
    });
    agents.onRunningChanged((running) => say({ event: `agents`, running }));
    return agents;
};

const flagsOf = (argv: readonly string[]) =>
    parseArgs({
        args: [...argv],
        options: {
            origin: { type: `string`, multiple: true, default: [] },
            cache: { type: `string` },
            "office-page": { type: `string` },
            "derived-cache": { type: `string` },
            // The ripgrep the app ships (ripgrep.ts); without it the one on PATH, and without that the folder is read here.
            "search-tools": { type: `string` },
            port: { type: `string`, default: `0` },
            // Where this computer's conversations are kept; under the reader's home unless the app names a place.
            "agents-home": { type: `string` },
            // Serve folders only: no agents on this computer at all.
            "no-agents": { type: `boolean`, default: false },
        },
    }).values;

const serveFolders = async (argv: readonly string[]): Promise<void> => {
    const values = flagsOf(argv);
    if (values.cache === undefined || values[`office-page`] === undefined) {
        log(
            `usage: intentic-files serve --origin <app origin>... --cache <dir> --office-page <dir> [--derived-cache <dir>] [--search-tools <dir>] [--port <n>]`,
        );
        process.exit(2);
    }
    const grants = new Grants();
    const asks = new Asks(say);
    const office = createLocalOffice({ cacheDir: values.cache, pageDir: values[`office-page`], log });
    // Beside the office cache the app names (`<app cache>/office`), unless it names one of its own.
    const derived = new DerivedTexts({ dir: values[`derived-cache`] ?? join(dirname(values.cache), `derived`), log });
    const archives = new Archives({ dir: join(dirname(values.cache), `archives`), log });
    archives.ready().catch((error: unknown) => log(`archives cannot be opened yet: ${errorMessage(error)}`));
    const tools = searchToolsIn(values[`search-tools`]);
    log(`search: ${tools.native ?? `no ripgrep here`}${tools.linux === undefined ? `` : `, ${tools.linux} for WSL folders`}`);
    const rg = tools.native === undefined && tools.linux === undefined ? undefined : ripgrepWith(tools);
    // The app's own browser, asked over the channel: by the agents here, and by those of the sandboxes it is paired with.
    const askBrowser = (body: Readonly<Record<string, unknown>>): Promise<unknown> => asks.ask({ verb: `browser`, body });
    const sandboxes = createSandboxLinks({ ask: askBrowser, version: VERSION, tools: CHATGPT_TOOLS, log: (line) => log(`[agents] ${line}`) });
    // Where this process answers, once it listens.
    const listens: { port?: number | undefined } = {};
    const agents = values[`no-agents`]
        ? undefined
        : agentsOfThisComputer(values[`agents-home`], {
              ask: askBrowser,
              sandboxes: sandboxes.origins,
              url: () => (listens.port === undefined ? undefined : `http://127.0.0.1:${listens.port}${AGENTS_BROWSER_PATH}`),
          });
    const server = createLocalFilesServer({
        grants,
        office,
        context: {
            watches: new Watches(log),
            build: `local-files-${VERSION}`,
            startedAt: Date.now(),
            ask: async (verb, path) => {
                await asks.ask({ verb, path });
            },
            derived,
            archives,
            rg,
            agents,
        },
        origins: new Set(values.origin),
        log,
    });
    const listening = Bun.serve({
        hostname: `127.0.0.1`,
        port: Number(values.port),
        // An event stream sends a heartbeat every two seconds, and most routes answer well inside this; the few that wait
        // on longer work have no idle bound at all.
        idleTimeout: 30,
        websocket: windowSockets((request) => server.fetch(request, listens.port ?? 0)),
        fetch: (request, self) => {
            if (new URL(request.url).pathname === STREAM_MUX_PATH) {
                const refused = server.refusesSocket(request, self.port ?? 0);
                if (refused !== undefined || self.upgrade(request, { data: windowSocketOf(request) })) {
                    return refused;
                }
            }
            if (unhurried(request)) {
                self.timeout(request, 0);
            }
            return server.fetch(request, self.port ?? 0);
        },
    });
    listens.port = listening.port;
    say({ event: `ready`, port: listening.port ?? 0, version: VERSION });

    const lines = createInterface({ input: process.stdin });
    lines.on(
        `line`,
        controlChannel({
            grants,
            server,
            archives,
            office,
            asks,
            sandboxes,
            say,
            log,
        }),
    );
    // The app is gone, or let go of this process: nothing may keep serving its folders, and nothing it was asked can be
    // answered any more. The office editor is let go of first, for at most OFFICE_CLOSE_MS: its listener's close waits
    // for every open connection, and an editor page left open in a window that is going too held this process, and its
    // binary, past the app's own exit, so an installer could not replace it (2026-10-05).
    lines.on(`close`, () => {
        asks.close();
        // Every turn and every harness process ends with this one: nothing of an agent outlives the app.
        agents?.close();
        sandboxes.close();
        // A close that fails or hangs never keeps the process alive. The timer stays ref'd: it is the ceiling on this exit.
        // allow(silent-catch): this process is exiting either way, and a close that failed has nothing left to report to.
        void within(office.close().catch(() => undefined), OFFICE_CLOSE_MS, undefined).finally(() => {
            void listening.stop(true);
            process.exit(0);
        });
    });
};

/** How long the office editor gets to close before this process exits anyway. */
const OFFICE_CLOSE_MS = 3_000;

const [command = `serve`, ...rest] = process.argv.slice(2);
if (command === `version`) {
    process.stdout.write(`${VERSION}\n`);
} else if (command === `serve`) {
    await serveFolders(rest);
} else {
    log(`unknown command ${command}: expected serve or version`);
    process.exit(2);
}
