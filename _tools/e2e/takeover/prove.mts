import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

// A sandbox taken over by a second computer, held against the real pieces: this checkout's platform and database, its `ic`,
// and its daemon in real containers. The two computers are two `INTENTIC_HOME`s, the first on this Docker engine and the
// second on one of its own, run in a container here: neither sees what the other has.
//
// Proved: the second computer reads the newest backup outside the first and says so; nothing is taken over while the sandbox
// can be reached; one press runs it there, with the files of the backup; and the first copy, started again, runs nothing:
// neither with the platform to ask nor without a network, where it may not even ask. Then its owner goes back to it.
//
// Everything it makes is its own (throwaway homes, a database, an engine, containers and volumes, named after the sandbox
// made here) and is removed at the end, whatever happened. No message leaves: the platform it starts has no mail and no push.
//   bun takeover/prove.mts --ic <binary> --image <an image with this checkout's daemon> --database <postgres url of a scratch server>

const { values: args } = parseArgs({
    options: {
        ic: { type: "string" },
        image: { type: "string" },
        database: { type: "string" },
        port: { type: "string", default: "6489" },
        keep: { type: "boolean", default: false },
    },
});
const { ic, image, database: server } = args;
if (ic === undefined || image === undefined || server === undefined) {
    throw new Error("--ic, --image and --database are what is proved, and against what");
}

const root = new URL("../../../", import.meta.url).pathname;
const token = randomBytes(24).toString("base64url");
const digest = createHash("sha256").update(token).digest("hex");
const slug = digest.slice(0, 12);
// Not under /tmp, over which the second engine mounts its own.
const base = mkdtempSync("/var/tmp/takeover-proof-");
const outside = join(base, "nas");
const database = `takeover_${slug}`;
const databaseUrl = new URL(server);
databaseUrl.pathname = `/${database}`;

const docker = (...words: string[]): string => execFileSync("docker", words, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const quietly = (...words: string[]): boolean => spawnSync("docker", words, { stdio: "ignore" }).status === 0;
const sql = (text: string, at = databaseUrl.href): string => execFileSync("psql", [at, "-qtAX", "-v", "ON_ERROR_STOP=1", "-c", text], { encoding: "utf8" }).trim();

// The bridge this host has on Docker's network, which containers and `ic` alike reach the platform by.
const bridge = docker("network", "inspect", "bridge", "--format", "{{(index .IPAM.Config 0).Gateway}}");
const platform = `http://${bridge}:${args.port}`;

interface Computer {
    readonly name: string;
    readonly home: string;
    // The engine it runs its sandboxes on, as DOCKER_HOST says it; this one's when it says none.
    engine?: string;
}
const computer = (name: string): Computer => {
    const home = join(base, name);
    mkdirSync(join(home, "machine"), { recursive: true });
    writeFileSync(join(home, "machine", "machine-id"), `${name}-${slug}`);
    return { name, home };
};
const first = computer("first");
const second = computer("second");

interface Ran {
    readonly code: number;
    readonly out: string;
    readonly all: string;
}
const engineOf = ({ engine }: Computer): NodeJS.ProcessEnv => (engine === undefined ? process.env : { ...process.env, DOCKER_HOST: engine });
const icEnv = (on: Computer): NodeJS.ProcessEnv => ({ ...engineOf(on), INTENTIC_HOME: on.home, HOST_LABEL: on.name, INTENTIC_NO_AUTOSTART: "1", PLATFORM_URL: platform });
const run = (on: Computer, words: readonly string[], more: NodeJS.ProcessEnv = {}): Ran => {
    const ran = spawnSync(ic, ["sandbox", ...words], { env: { ...icEnv(on), ...more }, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return { code: ran.status ?? -1, out: ran.stdout, all: `${ran.stdout}${ran.stderr}` };
};
// The same, while this script goes on.
const running = async (on: Computer, words: readonly string[]): Promise<Ran> => {
    const child = spawn(ic, ["sandbox", ...words], { env: icEnv(on), stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let all = "";
    child.stdout.on("data", (piece: Buffer) => {
        out += piece.toString();
        all += piece.toString();
    });
    child.stderr.on("data", (piece: Buffer) => {
        all += piece.toString();
    });
    const [code] = (await once(child, "close")) as [number | null];
    return { code: code ?? -1, out, all };
};
// What it answers with, every line of JSON as one.
const answerOf = (on: Computer, words: readonly string[], ran: Ran): Record<string, unknown> => {
    if (ran.code !== 0) {
        throw new Error(`${on.name}: ic sandbox ${words.map((word) => word.slice(0, 60)).join(" ")} ended with ${String(ran.code)}\n${ran.all}`);
    }
    return Object.assign({}, ...ran.out.split("\n").filter((one) => one.startsWith("{")).map((one) => JSON.parse(one) as object)) as Record<string, unknown>;
};
const done = (on: Computer, words: readonly string[], more: NodeJS.ProcessEnv = {}): Record<string, unknown> => answerOf(on, words, run(on, words, more));

let proved = 0;
const holds = (what: string, is: boolean, why: unknown = ""): void => {
    if (!is) {
        throw new Error(`NOT SO: ${what}\n${typeof why === "string" ? why : JSON.stringify(why, undefined, 2)}`);
    }
    proved += 1;
    console.log(`  ok  ${what}`);
};
const within = async <T,>(seconds: number, what: string, look: () => T | undefined): Promise<T> => {
    for (const until = Date.now() + seconds * 1000; Date.now() < until; await sleep(1000)) {
        const seen = look();
        if (seen !== undefined) {
            return seen;
        }
    }
    throw new Error(`waited ${String(seconds)} s: ${what}`);
};

const container = `intentic-sandbox-${slug}`;
const secondEngine = `takeover-engine-${slug}`;
// What a command in the sandbox's container on this computer says; undefined when it fails.
const inside = (on: Computer, ...words: string[]): string | undefined => {
    const said = spawnSync("docker", ["exec", container, ...words], { env: engineOf(on), encoding: "utf8" });
    return said.status === 0 ? said.stdout.trim() : undefined;
};
const answers = (on: Computer): true | undefined => (inside(on, "curl", "-fsS", "--max-time", "5", "localhost:8787/health") === undefined ? undefined : true);
const logsSince = (since: string): string => {
    const said = spawnSync("docker", ["logs", "--since", since, container], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return `${said.stdout}${said.stderr}`;
};
const row = (): Record<string, unknown> => JSON.parse(sql(`select row_to_json(s) from sandbox s where token = '${token}'`)) as Record<string, unknown>;
// What the platform last heard, made older: the wait for a press is ten minutes long.
const hoursPass = (): void => {
    sql(`update sandbox set "lastSeenAt" = now() - interval '3 hours' where token = '${token}'`);
    // And what the stopped copy last heard, on its own disk.
    const older = `const f="/history/.ic/second.json",fs=require("fs"),r=JSON.parse(fs.readFileSync(f,"utf8"));r.confirmedAt-=3*3600e3;r.namedAt-=3*3600e3;fs.writeFileSync(f,JSON.stringify(r))`;
    docker("run", "--rm", "--volumes-from", container, "--entrypoint", "node", image, "-e", older);
};

const startSecondEngine = async (): Promise<void> => {
    quietly("run", "-d", "--privileged", "--name", secondEngine, "-e", "DOCKER_TLS_CERTDIR=", "-v", `${base}:${base}`, "docker:29-dind", "--bip", "10.213.0.1/24");
    second.engine = `tcp://${docker("inspect", secondEngine, "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}")}:2375`;
    await within(90, "the second computer's engine answers", () => (spawnSync("docker", ["version"], { env: engineOf(second), stdio: "ignore" }).status === 0 ? true : undefined));
    const carried = spawnSync("sh", ["-c", `docker save "$0" | docker -H "$1" load`, image, second.engine], { encoding: "utf8" });
    if (carried.status !== 0) {
        throw new Error(`the image did not reach the second computer: ${carried.stderr}`);
    }
};

let api: ChildProcess | undefined;
const startPlatform = async (): Promise<void> => {
    sql(`create database ${database}`, server);
    const prisma = join(root, "_platform/prisma");
    execFileSync("node", ["node_modules/prisma/build/index.js", "migrate", "deploy"], { cwd: prisma, env: { ...process.env, DATABASE_URL: databaseUrl.href }, stdio: "ignore" });
    const log = openSync(join(base, "platform.log"), "w");
    api = spawn("bun", ["--conditions=@intentic/src", join(root, "_platform/api/src/main.ts")], {
        cwd: join(root, "_platform/api"),
        stdio: ["ignore", log, log],
        env: {
            PATH: process.env["PATH"],
            // Away from this user's own certificates, which would make it speak https.
            HOME: base,
            XDG_DATA_HOME: base,
            DATABASE_URL: databaseUrl.href,
            BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
            API_URL: platform,
            WEB_ORIGIN: platform,
            API_PORT: args.port,
            API_HOST: "0.0.0.0",
            // No sweep runs, so nobody is told anything.
            API_JOBS: "false",
        },
    });
    await within(60, "the platform answers", () => (spawnSync("curl", ["-fsS", "--max-time", "3", `${platform}/health`]).status === 0 ? true : undefined));
    sql(`insert into "user" (id, name, email, "updatedAt") values ('owner', 'Owner', 'owner@example.test', now())`);
    sql(`insert into sandbox (id, name, "ownerId", token, "tokenDigest", "tunnelId", "updatedAt") values ('row', 'Shop', 'owner', '${token}', '${digest}', '${slug}', now())`);
};

const cleanUp = (): void => {
    if (args.keep) {
        console.log(`kept: ${base}, ${container}, ${secondEngine}, database ${database}`);
        return;
    }
    // What the second engine runs goes first: an engine killed over a busy container may not end.
    spawnSync("docker", ["rm", "-f", container], { env: engineOf(second), stdio: "ignore" });
    quietly("stop", "-t", "20", secondEngine);
    quietly("rm", "-f", "-v", secondEngine);
    quietly("rm", "-f", container);
    for (const kind of ["volume", "network"]) {
        for (const id of docker(kind, "ls", "-q", "--filter", `name=${slug}`).split("\n").filter((one) => one !== "")) {
            quietly(kind, "rm", "-f", id);
        }
    }
    // Written by containers, as root.
    quietly("run", "--rm", "-v", `${base}:/base`, "alpine:3", "sh", "-c", "rm -rf /base/*");
    rmSync(base, { recursive: true, force: true });
};

try {
    console.log("the platform, and a sandbox on the first computer");
    await Promise.all([startPlatform(), startSecondEngine()]);
    mkdirSync(outside, { recursive: true });
    done(first, ["connect", "-y"], { CONNECT_TOKEN: token, SANDBOX_IMAGE: image, SANDBOX_HOSTNAME: `${slug}.sbx.example.test`, OWNER_EMAIL: "owner@example.test", WEB_ORIGIN: platform });
    await within(180, "the sandbox announces itself", () => (row()["activeHost"] === null ? undefined : true));
    holds("the platform has the first computer as the one that runs it", (row()["activeHost"] as { host?: string }).host === "first", row());
    docker("exec", container, "sh", "-c", "mkdir -p /work/shop && echo 'from the backup' > /work/shop/kept.txt");
    // A folder both reach, as a share is: on this one disk it has to be said that it outlives the computer.
    done(first, ["backup-outside", outside, "--synced"]);
    done(first, ["backup", slug, "--outside"]);
    docker("exec", container, "sh", "-c", "echo 'after it' > /work/shop/late.txt");

    console.log("the second computer is named");
    // The three steps the daemon has the two computers take, and its own note before the last (sandboxes/second-host.ts).
    const { key } = done(second, ["second", "key", slug, "--json"]);
    const { sealed } = done(first, ["second", "give", slug, "--peer", String(key), "--json"]);
    docker("exec", container, "sh", "-c", `mkdir -p /history/.ic && echo '${JSON.stringify({ v: 1, host: second.name, namedAt: Date.now(), confirmedAt: Date.now() })}' > /history/.ic/second.json`);
    const taken = done(second, ["second", "take", slug, "--sealed", String(sealed), "--json"]);
    holds("it reads the backup", typeof taken["backupAt"] === "number", taken);
    done(second, ["second", "ask", "--json"]);
    holds("and the platform hears of it", (row()["secondHost"] as { host?: string } | null)?.host === "second", row());

    const early = run(second, ["take-over", slug, "--yes", "--json"]);
    holds("it takes nothing over while the sandbox can be reached", early.code !== 0 && early.all.includes("it can be reached on its own computer"), early.all);

    console.log("the first computer is lost");
    docker("kill", container);
    hoursPass();

    console.log("one press");
    sql(`update sandbox set "takeOverAskedAt" = now() where token = '${token}'`);
    const asked = done(second, ["second", "ask", "--json"]);
    holds("the second computer hears it once", asked["take"] === true && asked["slug"] === slug, asked);
    holds("and only once", done(second, ["second", "ask", "--json"])["take"] === undefined);
    const words = ["take-over", slug, "--yes", "--json"];
    const pressed = running(second, words);
    await Promise.race([within(400, "it answers there", () => answers(second)), pressed]);
    // No edge runs here, so its word that the address answers, which ic waits for, is put in.
    const edge = `#!/bin/sh\n/usr/bin/curl "$@" | sed 's/"reach":{"state":"[a-z]*"/"reach":{"state":"reachable"/'\n`;
    spawnSync("docker", ["exec", "-i", "-u", "0", container, "sh", "-c", "cat > /usr/local/bin/curl && chmod 755 /usr/local/bin/curl"], { env: engineOf(second), input: edge });
    const over = answerOf(second, words, await pressed);
    holds("it runs there now, and says how old its data is", over["tookOver"] === true && typeof over["backupAt"] === "number", over);
    holds("with the files of the backup", inside(second, "cat", "/work/shop/kept.txt") === "from the backup");
    holds("and none written since", inside(second, "ls", "/work/shop") === "kept.txt", inside(second, "ls", "/work/shop"));
    await within(120, "the platform has the second computer", () => ((row()["activeHost"] as { host?: string } | null)?.host === "second" ? true : undefined));
    const told = row()["takenOver"] as { from?: string; host?: string; backupAt?: string } | null;
    holds("the platform says so to its owner", told?.from === "first" && told.host === "second" && told.backupAt !== undefined, told);
    holds("the second computer is named no more", row()["secondHost"] === null);

    const says = async (since: string, what: RegExp): Promise<string> =>
        within(240, `the first computer's copy says ${String(what)}`, () => {
            const said = logsSince(since);
            return what.test(said) ? said : undefined;
        });

    console.log("the first computer comes back without a network");
    const networks = Object.keys(JSON.parse(docker("inspect", container, "--format", "{{json .NetworkSettings.Networks}}")) as object);
    for (const network of networks) {
        docker("network", "disconnect", "-f", network, container);
    }
    const alone = new Date().toISOString();
    docker("start", container);
    const waited = await says(alone, /may have taken this sandbox over|this copy starts/u);
    holds("its copy waits: the second computer may run the sandbox by now", !waited.includes("this copy starts"), waited.slice(-3000));

    console.log("and then its network");
    const joined = new Date().toISOString();
    for (const network of networks) {
        docker("network", "connect", network, container);
    }
    const heard = await says(joined, /this copy restarts on standby/u);
    holds("the platform tells it which computer runs the sandbox", heard.includes("second"), heard.slice(-3000));
    await within(240, "it is back, on standby", () => answers(first) && (inside(first, "test", "-s", "/history/.ic/standby.json") === undefined ? undefined : true));
    await sleep(5000);
    holds("the second computer still runs it", (row()["activeHost"] as { host?: string }).host === "second" && answers(second) === true, row());

    console.log("and its owner goes back to it");
    done(first, ["claim", slug]);
    await within(300, "the platform has the first computer again", () => ((row()["activeHost"] as { host?: string }).host === "first" ? true : undefined));
    // What a tunnel handed over tells it on the spot; with no edge here, its next start does.
    spawnSync("docker", ["restart", container], { env: engineOf(second), stdio: "ignore" });
    await within(300, "the second computer's copy is on standby", () => inside(second, "test", "-s", "/history/.ic/standby.json") !== undefined || undefined);
    holds("the first computer runs it, and the second one's copy is on standby", (row()["activeHost"] as { host?: string }).host === "first" && inside(first, "test", "-e", "/history/.ic/standby.json") === undefined, row());

    console.log(`${String(proved)} proved`);
} catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
} finally {
    cleanUp();
    api?.kill("SIGTERM");
    if (!args.keep) {
        await sleep(1500);
        spawnSync("psql", [server, "-qc", `drop database if exists ${database} with (force)`], { stdio: "ignore" });
        rmSync(base, { recursive: true, force: true });
    }
}
