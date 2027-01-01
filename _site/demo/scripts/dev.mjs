#!/usr/bin/env node
// The demo's dev server, started one of two ways.
//
// - BY HAND, or anywhere outside an agent's turn (no conversation stamp): Vite in the foreground on 47146, as it always
//   was; arguments go to Vite.
// - FROM AN AGENT'S TURN (INTENTIC_TURN_OWNER names its conversation): a MANAGED PREVIEW, one per conversation. A second
//   start finds the first and prints its address; a new one starts in the background, writes its record
//   (@intentic/constants/dev-previews), prints its address once it answers, and the command returns. The server
//   outlives the command and the turn, keeps its record current while it is used, and goes to sleep after 10 minutes with
//   no request and no open page (vite.config.ts, previewKeeper): its address stays, held by this script (`asleep`), and
//   opening the page starts the server again. At most three are awake at once across the sandbox: starting a fourth puts
//   the least recently used to sleep. `--stop` stops this conversation's; `--list` lists every one.
//   With pages named, it answers with pictures of them instead (pictures.mjs), or films of their first visit (films.mjs).
//
// Why (2026-10-26): five to seven conversations each ran a demo server of their own at 1.5-1.9 GB, up for the whole
// turn and idle most of it, on one 21 GB sandbox; and the skill's `pkill -f vite`, run by one, stopped all of them.
//
// Each preview is its own origin, `http://<conversation>.demo.localhost:<port>/demo/`, so one conversation's seeded
// sign-in and chosen look never land in another's page. The port is the conversation's own (preferredPort) unless
// something else holds it, so the origin survives a restart.
//
// INTENTIC_PREVIEW_DIRECT=1 runs Vite in the foreground even in a turn, for the rare check that needs its console.
// A PORT in the environment (the `demo` target in the repository's .intentic/run.json, run in the sandbox) does the same
// on that port.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, readFileSync } from "node:fs";
import { createServer, get } from "node:http";
import { dirname, join } from "node:path";
import { getHeapStatistics } from "node:v8";
import {
    clearEnded,
    endedNote,
    freePreviewPort,
    hostLabel,
    noteStop,
    OWNER_ENV,
    openPreviewLog,
    overCap,
    parseRecord,
    pidNamespaceOf,
    preferredPort,
    PREVIEW_ASLEEP_MS,
    PREVIEW_CAP,
    PREVIEW_IDLE_MS,
    previewsDir,
    readRecords,
    RECORD_ENV,
    recordPath,
    sleepPreview,
    startTicksOf,
    stopPreview,
    touchRecord,
    writeRecord,
} from "@intentic/constants/dev-previews";

const LABEL = "demo";
const ROOT = join(import.meta.dirname, "..");
// Without Vite's own process lock (8.4), on every start alike. It refuses a second server of the same root, and keeps its
// records in the optimizer cache: every conversation sees its checkout at one path and shares one cache (vite.shared.ts),
// so another conversation's demo read as a duplicate of this one and no second preview started (2026-12-24). A real
// duplicate is still caught: a conversation's by its record here, any other by its port (strictPort).
const VITE = [join(ROOT, "node_modules", "vite", "bin", "vite.js"), "--bypass-lock"];
// The two stamps a process carries that are not a conversation (_sandbox/sandbox/src/seams/workload-stamp.ts).
const NOT_CONVERSATIONS = new Set(["daemon", "one-shot"]);
// How long a start may take to answer. It bundles the page as it is first asked for (vite.shared.ts, DEV_BUNDLED); served
// module by module, the first start of a new optimizer cache bundles monaco, mermaid and shiki, and one waiting on
// another's priming waits for that too.
const READY_MS = 6 * 60_000;
const USAGE = `pnpm -C _site/demo dev [<page>... | --stop | --list | --states]   (in an agent's turn; \`preview demo\` is the same)

  (nothing)  this conversation's demo preview: started, or found already running; prints its address
  <page>...  pictures of those pages and what is wrong with them: see below
  --first    with pages: how often the screen changes as each is opened for the first time
  --stop     stop this conversation's preview
  --list     every running preview, and why this conversation's last one stopped
  --states   every state a page's query can ask the demo for

Outside a turn, or with INTENTIC_PREVIEW_DIRECT=1, it runs Vite in the foreground and passes arguments to it.`;

const say = (line = "") => process.stdout.write(`${line}\n`);

const ago = (at) => {
    const minutes = Math.round((Date.now() - at) / 60_000);
    return minutes < 1 ? "just now" : minutes < 90 ? `${String(minutes)} min ago` : `${String(Math.round(minutes / 60))} h ago`;
};

const syncExtensions = () => spawnSync(process.execPath, [join(ROOT, "scripts", "sync-extensions.mjs")], { cwd: ROOT, stdio: "inherit" }).status ?? 1;

// Bound Vite 8 / Rolldown / Rayon / Tokio thread pools on managed dev previews unless the caller set them explicitly:
// unconstrained, each Vite preview spawned ~93 threads (48 rolldown-worker + 25 Rayon + 8 rolldown-io) on a 24-thread
// host, multiplying context switches and allocator arenas across concurrent previews.
const previewThreadEnv = (base = process.env) => ({
    RAYON_NUM_THREADS: "4",
    TOKIO_WORKER_THREADS: "4",
    ROLLDOWN_WORKER_THREADS: "4",
    ROLLDOWN_MAX_BLOCKING_THREADS: "4",
    UV_THREADPOOL_SIZE: "4",
    ...base,
});

// A ceiling on the preview's V8 heap, unless the caller set one or V8's own is lower already. Left at the 4 GB V8 takes
// on a big machine, garbage piles up long before a full collection: 12 edits took a preview from 1.2 GB to 2.2-2.6 GB
// with 0.63 GB of it live, and to 1.7-1.8 GB under this ceiling with edits as quick (2026-12-25). Live heap was the same
// after 60 edits and 0.8 GB after a visit to every main route. A flag, not NODE_OPTIONS, which Vite's children inherit.
const HEAP_MB = 2048;
const previewHeapArgs = () =>
    /max[-_]old[-_]space/u.test(process.env.NODE_OPTIONS ?? "") || getHeapStatistics().heap_size_limit <= HEAP_MB * 1024 * 1024
        ? []
        : [`--max-old-space-size=${String(HEAP_MB)}`];

// Vite in the foreground, as before managed previews: its exit is this script's.
const direct = (args) => {
    const synced = syncExtensions();
    if (synced !== 0) {
        process.exit(synced);
    }
    const vite = spawn(process.execPath, [...previewHeapArgs(), ...VITE, ...args], { cwd: ROOT, stdio: "inherit", env: previewThreadEnv() });
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
        process.on(signal, () => vite.kill(signal));
    }
    vite.on("exit", (code, signal) => process.exit(code ?? (signal === null ? 1 : 128)));
};

// Whether the server answers at all on its port, any status: an answer means it is listening and serving.
const answers = (port) =>
    new Promise((resolve) => {
        const request = get({ host: "127.0.0.1", port, path: "/demo/", timeout: 2_000 }, (response) => {
            response.resume();
            resolve(true);
        });
        request.on("error", () => resolve(false));
        request.on("timeout", () => {
            request.destroy();
            resolve(false);
        });
    });

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const tail = (path, lines = 20) => {
    try {
        return readFileSync(path, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
    } catch {
        // a log that was never written has nothing to show.
        return "";
    }
};

const address = (record) => {
    say(`Demo preview for ${record.conversation}: ${record.url}`);
    say(`  curl and anything that cannot resolve *.localhost: http://127.0.0.1:${String(record.port)}/demo/ (another origin, same server)`);
    say(
        `  It keeps running across this conversation's turns. After ${String(PREVIEW_IDLE_MS / 60_000)} minutes unused its server stops, and opening the address starts it again.`,
    );
    say(`  Pictures of a page, light and dark, desktop and phone, with what is wrong on it: preview demo <page>. More: preview demo --help.`);
    say(`  Log: ${record.log}. Stop it: preview demo --stop (or pnpm -C _site/demo dev --stop).`);
};

const reportEnded = (dir, owner) => {
    const ended = endedNote(dir, owner, LABEL);
    if (ended !== undefined) {
        say(`Your last demo preview was stopped ${ago(ended.at)}: ${ended.reason}.`);
        clearEnded(dir, owner, LABEL);
    }
};

const recordOf = (owner) => readRecords(previewsDir()).find((record) => record.conversation === owner && record.label === LABEL);

// This conversation's preview, answering: the one it has, else one started here; undefined, with why already said, when
// it could not be started. One asleep is started from this shell rather than woken: this turn's own mounts and
// dependencies are the ones to serve.
const running = async (owner) => {
    const dir = previewsDir();
    const mine = recordOf(owner);
    if (mine !== undefined && mine.asleep !== true) {
        touchRecord(recordPath(dir, owner, LABEL));
        return (await answering(mine.port, () => startTicksOf(mine.pid) === mine.startTicks)) ? mine : undefined;
    }
    if (mine !== undefined) {
        await stopPreview(dir, mine, `started again by ${owner}`);
        clearEnded(dir, owner, LABEL);
    }
    reportEnded(dir, owner);
    return launch(owner);
};

// Whether the server answers before it exits or READY_MS is up. The answer is remembered: asked again after the loop, a
// server busy with its first pages missed the second one on a loaded machine and was stopped as one that never came up
// (2026-12-23).
const answering = async (port, alive) => {
    const deadline = Date.now() + READY_MS;
    let answered = await answers(port);
    while (!answered && alive() && Date.now() < deadline) {
        await delay(250);
        answered = await answers(port);
    }
    return answered && alive();
};

// A new server for this conversation, past the cap by putting the least recently used to sleep.
const launch = async (owner) => {
    const dir = previewsDir();
    if (syncExtensions() !== 0) {
        return undefined;
    }
    const records = readRecords(dir).filter((record) => record.conversation !== owner || record.label !== LABEL);
    for (const victim of overCap(records)) {
        say(`Putting ${victim.conversation}'s demo preview to sleep, the least recently used, to keep ${String(PREVIEW_CAP)} awake at most.`);
        await sleepPreview(dir, victim, `cap: ${owner} started one while ${String(PREVIEW_CAP)} were awake, and this one was used least recently`);
    }
    const port = await freePreviewPort(new Set(records.map((record) => record.port)), preferredPort(owner));
    if (port === undefined) {
        say("demo: every preview port (47150-47199) is taken; `preview demo --list` shows what holds them.");
        return undefined;
    }
    const { path: log, fd: out } = openPreviewLog(dir, owner, LABEL);
    const path = recordPath(dir, owner, LABEL);
    // Its own session, so the turn's terminal closing does not take it along, and its own process group, the unit the
    // keepers signal.
    const child = spawn(process.execPath, [...previewHeapArgs(), ...VITE, "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
        cwd: ROOT,
        detached: true,
        stdio: ["ignore", out, out],
        env: { ...previewThreadEnv(), [RECORD_ENV]: path },
    });
    closeSync(out);
    child.unref();
    const alive = () => child.exitCode === null && child.signalCode === null;
    const pid = child.pid ?? 0;
    const record = {
        v: 1,
        conversation: owner,
        label: LABEL,
        pid,
        startTicks: startTicksOf(pid) ?? "0",
        pidNamespace: pidNamespaceOf(),
        port,
        url: `http://${hostLabel(owner)}.demo.localhost:${String(port)}/demo/`,
        root: ROOT,
        log,
        startedAt: Date.now(),
        lastActiveAt: Date.now(),
    };
    writeRecord(dir, record);
    say(`Starting the demo preview on port ${String(port)} (its first page takes about half a minute)…`);
    const answered = await answering(port, alive);
    if (!answered) {
        const exited = !alive();
        say(exited ? "demo: the server exited before it answered. Its log:" : "demo: the server did not answer in time. Its log so far:");
        say(tail(log));
        if (!exited) {
            await stopPreview(dir, record, "it did not answer within six minutes of starting");
            clearEnded(dir, owner, LABEL);
        }
        return undefined;
    }
    return record;
};

const start = async (owner) => {
    if (recordOf(owner) !== undefined) {
        say("Already running.");
    }
    const record = await running(owner);
    if (record === undefined) {
        return 1;
    }
    address(record);
    return 0;
};

// `preview demo <page>...`: pictures of the pages, the preview started first when it is not up (pictures.mjs, loaded only
// here: it brings a browser driver), or with `--first` how each opens for the first time (films.mjs).
const shoot = async (owner, args) => {
    const { pictures, PicturesError } = await import("./pictures.mjs");
    const take = args.includes("--first") ? (await import("./films.mjs")).films : pictures;
    const base = async () => {
        const record = await running(owner);
        if (record === undefined) {
            throw new PicturesError("the preview did not start");
        }
        return record.url;
    };
    try {
        return await take(args, { owner, base, say });
    } catch (error) {
        if (error instanceof PicturesError || error.code?.startsWith?.("ERR_PARSE_ARGS")) {
            say(`preview demo: ${error.message}`);
            return 2;
        }
        throw error;
    }
};

// Whether a request is someone opening a page, and not the sandbox's port probe or a page left open calling its server.
const opensPage = (request) =>
    request.method === "GET" && request.url?.startsWith("/demo") === true && request.headers.accept?.includes("text/html") === true;

// A PREVIEW ASLEEP: what a server turns itself into (vite.config.ts), under the pid its record names. It holds the port,
// and on the first page opened starts a server there, keeps that request waiting until it answers, and sends it on.
const asleep = (path, reason) => {
    const record = parseRecord(readFileSync(path, "utf8"));
    if (record === undefined) {
        process.exit(0);
    }
    writeRecord(dirname(path), { ...record, asleep: true });
    say(`Asleep: ${reason}`);
    const waiting = [];
    const wake = async () => {
        server.close();
        const fresh = await launch(record.conversation);
        for (const { request, response } of waiting) {
            if (fresh === undefined) {
                response.writeHead(502, { "content-type": "text/plain" });
                response.end(`The preview did not start again. Its log:\n${tail(record.log)}`);
            } else {
                response.writeHead(307, {
                    location: fresh.port === record.port ? request.url : new URL(request.url, fresh.url).href,
                    connection: "close",
                });
                response.end();
            }
        }
        setTimeout(() => process.exit(0), 1_000);
    };
    const server = createServer((request, response) => {
        if (!opensPage(request)) {
            response.writeHead(503, { connection: "close" });
            response.end();
            return;
        }
        waiting.push({ request, response });
        if (waiting.length === 1) {
            void wake();
        }
    });
    server.requestTimeout = 0;
    server.listen({ host: "127.0.0.1", port: record.port });
    setTimeout(() => {
        noteStop(dirname(path), record, `unused for ${String((PREVIEW_IDLE_MS + PREVIEW_ASLEEP_MS) / 60_000)} minutes`);
        process.exit(0);
    }, PREVIEW_ASLEEP_MS);
};

const stop = async (owner) => {
    const dir = previewsDir();
    const mine = readRecords(dir).find((record) => record.conversation === owner && record.label === LABEL);
    if (mine === undefined) {
        say("This conversation has no demo preview running.");
        reportEnded(dir, owner);
        return 0;
    }
    await stopPreview(dir, mine, `stopped by ${owner} itself`);
    clearEnded(dir, owner, LABEL);
    say(`Stopped ${mine.url}.`);
    return 0;
};

const list = (owner) => {
    const dir = previewsDir();
    const records = readRecords(dir);
    if (records.length === 0) {
        say("No previews are running.");
    }
    for (const record of records) {
        const yours = record.conversation === owner ? "  (this conversation)" : "";
        say(
            `${record.label}  ${record.conversation}  ${record.url}  started ${ago(record.startedAt)}, last used ${ago(record.lastActiveAt)}${record.asleep === true ? ", asleep: opening it starts it again" : ""}${yours}`,
        );
    }
    say(`At most ${String(PREVIEW_CAP)} are awake at once; one unused for ${String(PREVIEW_IDLE_MS / 60_000)} minutes goes to sleep.`);
    if (owner !== undefined) {
        reportEnded(dir, owner);
    }
    return 0;
};

const main = async () => {
    const args = process.argv.slice(2);
    const owner = process.env[OWNER_ENV];
    const [flag, reason] = args;
    if (flag === "--asleep") {
        asleep(process.env[RECORD_ENV], reason);
        return;
    }
    // A run that is handed a PORT is the sandbox running the repository's `demo` target (.intentic/run.json): Vite in the
    // foreground of its terminal, on that port, behind the preview proxy (vite.config.ts, allowedHosts), never a managed
    // preview.
    const assigned = process.env["PORT"];
    const started = assigned !== undefined && assigned !== "";
    const inTurn = !started && owner !== undefined && owner !== "" && !NOT_CONVERSATIONS.has(owner) && process.env["INTENTIC_PREVIEW_DIRECT"] !== "1";
    if (args.includes("--list")) {
        process.exit(list(inTurn ? owner : undefined));
    }
    if (!inTurn) {
        if (args.includes("--stop")) {
            say("demo: --stop stops a conversation's managed preview, and this shell is not in one.");
            process.exit(2);
        }
        direct(started ? [...args, "--port", assigned] : args);
        return;
    }
    if (args.includes("--help") || args.includes("-h")) {
        say(`${USAGE}\n\n${(await import("./pictures.mjs")).PICTURES_USAGE}\n\n${(await import("./films.mjs")).FILMS_USAGE}`);
        process.exit(0);
    }
    if (args.includes("--stop")) {
        process.exit(await stop(owner));
    }
    if (args.includes("--states")) {
        say((await import("./pictures.mjs")).statesText());
        process.exit(0);
    }
    if (!existsSync(VITE[0])) {
        say(`demo: ${VITE[0]} is missing: install the workspace's dependencies first.`);
        process.exit(2);
    }
    if (args.some((arg) => !arg.startsWith("-"))) {
        process.exit(await shoot(owner, args));
    }
    if (args.length > 0) {
        say(
            `demo: in an agent's turn the demo runs as this conversation's managed preview, on a port of its own; ${args.join(" ")} is not taken without a page.\n`,
        );
        say(USAGE);
        process.exit(2);
    }
    process.exit(await start(owner));
};

await main();
