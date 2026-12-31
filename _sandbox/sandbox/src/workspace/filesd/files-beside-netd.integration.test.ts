import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readlink, readdir, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { SESSION_PROOF_HEADER } from "@intentic/sandbox-contract/policy/session-proof";
import { waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { BY_THE_DAEMON, HEARD_WRITES, RECORD_READS, STAY_DOWN } from "./files-daemon.testing.js";
import {
    as,
    BIG,
    downloadTicket,
    FILES_RULES,
    type FilesPlace,
    type FilesWorld,
    filesWorld,
    mediaTicket,
    PEOPLE,
    type Person,
    proofOf,
} from "./files-rules.testing.js";

/* THE WORKSPACE'S FILES SERVED BESIDE THE DAEMON, END TO END ON THE REAL BINARIES: netd starts files-daemon.testing.ts as
its daemon and filesd beside it, over one workspace. The rules are the ones the daemon alone is held to
(files-rules.integration.test.ts). Then every request in a long list is asked of this and of a netd without filesd, over
the same files, and their answers compared; and then what only the two together can show: an access that ends while they
work, a daemon that hangs, is killed or stays gone, and a filesd that is.

Both binaries are the checkout's builds by default; INTENTIC_NETD_BINARY and INTENTIC_FILESD_BINARY name others. CI's
blood-check job builds both and runs this file in its `netd` lane (checks.yml). */

const ROOT = repoRoot(import.meta.url);
const NETD = process.env["INTENTIC_NETD_BINARY"] ?? join(ROOT, "_sandbox/netd/dist-bin/intentic-netd");
const FILESD = process.env["INTENTIC_FILESD_BINARY"] ?? join(ROOT, "_sandbox/filesd/dist-bin/intentic-filesd");
const built = requires(
    existsSync(NETD) && existsSync(FILESD),
    `netd's and filesd's builds at ${NETD} and ${FILESD} (_tools/blood/build.sh linux-x64 netd.main _sandbox/netd/dist-bin/intentic-netd, and filesd.main _sandbox/filesd/dist-bin/intentic-filesd)`,
    { lane: "netd" },
);

const PATIENCE_MS = 30_000;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const freePort = (): Promise<number> =>
    new Promise((resolve, reject) => {
        const server = createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            server.close(() => resolve(typeof address === "object" && address !== null ? address.port : 0));
        });
    });

const until = (what: string, ready: () => Promise<boolean>, ms = PATIENCE_MS): Promise<void> =>
    waitFor(
        async () => {
            if (!(await ready().catch(() => false))) {
                throw new Error(`waited ${ms} ms for ${what}`);
            }
        },
        { timeout: ms, interval: 25 },
    );

interface Running {
    readonly place: FilesPlace;
    // The processes under this netd running `program`, by the path of what they execute or their second argument.
    readonly pids: (program: string) => Promise<number[]>;
    readonly said: () => string;
    readonly stop: () => Promise<void>;
}

const running = async (world: FilesWorld, runDir: string, options: { readonly parts: string; readonly filesd?: string }): Promise<Running> => {
    const [port, loopback] = [await freePort(), await freePort()];
    await mkdir(runDir, { recursive: true });
    const daemon = [process.execPath, "--conditions=@intentic/src", join(import.meta.dirname, "files-daemon.testing.ts"), world.root, world.history];
    const netd: ChildProcess = spawn(NETD, ["--run-dir", runDir, "--", ...daemon], {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
            ...process.env,
            NODE_ENV: "test",
            NETD_LOG: "info",
            INTENTIC_FILESD: options.filesd ?? FILESD,
            INTENTIC_REBUILT_PARTS: options.parts,
            FILES_TEST_PORT: String(port),
            FILES_TEST_LOOPBACK_PORT: String(loopback),
        },
    });
    let said = "";
    netd.stdout?.on("data", (chunk: Buffer) => (said += chunk.toString()));
    netd.stderr?.on("data", (chunk: Buffer) => (said += chunk.toString()));
    const pids = async (program: string): Promise<number[]> => {
        const found: number[] = [];
        for (const name of (await readdir("/proc")).filter((entry) => /^\d+$/u.test(entry))) {
            const exe = await readlink(`/proc/${name}/exe`).catch(() => "");
            const line = await readFile(`/proc/${name}/cmdline`, "utf8").catch(() => "");
            const parent = /^PPid:\s+(\d+)/mu.exec(await readFile(`/proc/${name}/status`, "utf8").catch(() => ""))?.[1];
            if (Number(parent) === netd.pid && (exe === program || line.includes(program))) {
                found.push(Number(name));
            }
        }
        return found;
    };
    const place: FilesPlace = {
        ...world,
        beside: options.parts !== "none",
        send: (path, init, onLoopback = false) => fetch(`http://127.0.0.1:${onLoopback ? loopback : port}${path}`, init),
    };
    const stop = async (): Promise<void> => {
        const gone = new Promise((resolve) => netd.once("exit", resolve));
        netd.kill("SIGTERM");
        await Promise.race([gone, sleep(5_000).then(() => netd.kill("SIGKILL"))]);
    };
    try {
        await until("the daemon to serve", async () => (await as(place, "owner", "/workspace/raw?path=web/index.html")).status === 200);
        if (options.parts !== "none" && options.filesd === undefined) {
            await until(
                "filesd to serve",
                async () => (await as(place, "owner", "/workspace/raw?path=web/index.html")).headers.get(BY_THE_DAEMON) === null,
            );
        }
    } catch (error) {
        await stop();
        throw new Error(`${error instanceof Error ? error.message : String(error)}; netd said:\n${said}`, { cause: error });
    }
    return { place, pids, said: () => said, stop };
};

const DAEMON = "files-daemon.testing.ts";
const raw = (place: FilesPlace, person: Person, path: string): Promise<Response> =>
    as(place, person, `/workspace/raw?${new URLSearchParams({ path })}`);
const isBeside = (answer: Response): boolean => answer.headers.get(BY_THE_DAEMON) === null;

let world: FilesWorld;
let beside: Running;
let alone: Running;

beforeAll(async () => {
    if (!built.runs) {
        return;
    }
    world = await filesWorld();
    // One after the other: both have the same history, and only one can make its databases.
    beside = await running(world, join(world.history, "run-beside"), { parts: "filesd" });
    alone = await running(world, join(world.history, "run-alone"), { parts: "none" });
}, 90_000);
afterAll(async () => {
    await Promise.all([beside?.stop(), alone?.stop()]);
    await world?.remove();
});

for (const { name, run } of FILES_RULES) {
    test.skipIf(!built.runs)(
        built.title(name),
        async () => {
            await expect(run(beside.place)).resolves.toBeUndefined();
        },
        30_000,
    );
}

const PATHS = [
    "web/index.html",
    "web/notes.md",
    "web/logo.png",
    "web/empty.txt",
    "web/naïve café.txt",
    "web/inside",
    "web/loop",
    "web/dangling",
    "web/pipe",
    "web",
    "web/app",
    "web/up",
    "web/up/web/index.html",
    "web/to-finance/payroll.csv",
    "web/payroll.csv",
    "web/chain.csv",
    "web/node_modules/dep/index.js",
    "web/node_modules/dep",
    "web/away.txt",
    "web/away/secret.txt",
    "web/owner.json",
    "docs/guide.md",
    "docs/latin1.txt",
    "docs/utf16.txt",
    "docs/deep",
    "docs/deep/er",
    "finance",
    "finance/payroll.csv",
    "readme.md",
    "missing",
    "web/missing",
    "web/index.html/x",
    "docs/guide.md/",
    "",
    ".",
    "..",
    "/",
    "./web/index.html",
    "web//index.html",
    "/web/index.html",
    "web/./notes.md",
    "web/../web/notes.md",
    "docs/../docs/guide.md",
    "..\\web",
    "web\\index.html",
    "C:\\x",
    "c:/web",
    "web/index.html\0",
    "%77eb/index.html",
    ".git",
    ".git/config",
    ".GIT/config",
    ".intentic",
    ".intentic/claude.json",
    ".intentic/identity",
    ".intentic/identity/owner.json",
    ".intentic/config",
    ".intentic/secrets/auth",
    ".intentic/records",
    ".intentic/records/sessions",
    ".intentic/records/sessions/claude/plans",
    ".intentic/records/sessions/claude/plans/plan.md",
    ".intentic/records/artifacts/attachments",
    ".intentic/records/artifacts/attachments/u1/seen.txt",
    ".intentic/local/browser",
    ".intentic/local",
    "node_modules",
    "node_modules/.pnpm",
    `${"x/".repeat(2100)}y`,
    "x".repeat(300),
] as const;
const ROUTES = [
    (path: string) => `/workspace/raw?${new URLSearchParams({ path })}`,
    (path: string) => `/workspace/file?${new URLSearchParams({ path })}`,
    (path: string) => `/workspace/file?${new URLSearchParams({ path, offset: "2", limit: "5" })}`,
    (path: string) => `/workspace/children?${new URLSearchParams({ path })}`,
    (path: string) => `/workspace/children?${new URLSearchParams({ path, depth: "3" })}`,
] as const;

// Those of an answer's fields that say something about it. A length is left out where Node had not said it.
const COMPARED = [
    "content-type",
    "cache-control",
    "etag",
    "accept-ranges",
    "content-range",
    "content-disposition",
    "x-content-type-options",
    "referrer-policy",
    "access-control-allow-origin",
] as const;
const told = async (answer: Response): Promise<object> => {
    const body = Buffer.from(await answer.arrayBuffer()).toString("latin1");
    return {
        status: answer.status,
        fields: Object.fromEntries(COMPARED.map((name) => [name, answer.headers.get(name)])),
        // In whatever order each names the fields.
        body: answer.headers.get("content-type") === "application/json" ? (JSON.parse(body) as unknown) : body,
    };
};

test.skipIf(!built.runs)(
    built.title("whatever is asked, by whomever, is answered as the daemon answers it"),
    async () => {
        let carried = 0;
        const asks = (Object.keys(PEOPLE) as Person[]).flatMap((person) =>
            PATHS.flatMap((path) => ROUTES.map((route) => ({ person, url: route(path) }))),
        );
        const both = async ({ person, url }: (typeof asks)[number]): Promise<void> => {
            const [ours, theirs] = await Promise.all([as(beside.place, person, url), as(alone.place, person, url)]);
            carried += isBeside(ours) ? 1 : 0;
            expect({ person, url, answer: await told(ours) }).toEqual({ person, url, answer: await told(theirs) });
        };
        for (let at = 0; at < asks.length; at += 16) {
            await Promise.all(asks.slice(at, at + 16).map(both));
        }
        // Most of the list is what nobody may have or what is spelled oddly, which filesd leaves to the daemon.
        expect(carried).toBeGreaterThan(250);
    },
    120_000,
);

test.skipIf(!built.runs)(
    built.title("an access that ends is over at once, for what is under way too"),
    async () => {
        const { place } = beside;
        const token = await place.mint("tim@example.com");
        const asTim = (path: string): Promise<Response> => place.send(path, { headers: { authorization: `Bearer ${token}` } });
        const roster = async (method: string, body: object): Promise<void> => {
            const answer = await as(place, "owner", "/members", {
                method,
                body: JSON.stringify(body),
                headers: { "content-type": "application/json" },
            });
            expect([answer.status, await answer.text()]).toEqual([200, expect.any(String)]);
        };
        const tim = (areas: readonly string[]) => ({ email: "tim@example.com", tier: "viewer", areas, agents: "off" });
        await roster("POST", tim(["web/", "docs/"]));
        const [web, docs] = ["/workspace/raw?path=web/index.html", "/workspace/raw?path=docs/guide.md"];
        const first = await asTim(web);
        expect([first.status, isBeside(first), (await asTim(docs)).status]).toEqual([200, true, 200]);
        // A folder taken away.
        await roster("POST", tim(["docs/"]));
        expect([(await asTim(web)).status, (await asTim(docs)).status]).toEqual([403, 200]);
        // And given back, then everything taken, with a download half done: more than the sockets between hold is still to come.
        const large = join(place.root, "web/large.bin");
        await writeFile(large, Buffer.alloc(64 << 20, 1));
        await roster("POST", tim(["web/"]));
        const download = await asTim("/workspace/raw?path=web/large.bin");
        const reader = download.body!.getReader();
        await reader.read();
        await roster("DELETE", { email: "tim@example.com" });
        expect((await asTim(web)).status).toBe(403);
        let more = 0;
        const cut = (async () => {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) {
                    return "whole";
                }
                more += value.length;
            }
        })().catch(() => "cut");
        expect(await cut).toBe("cut");
        expect(more).toBeLessThan(64 << 20);
        await rm(large);
    },
    60_000,
);

test.skipIf(!built.runs)(
    built.title("downloads that end or are left half way leave room for the next, and filesd as it was"),
    async () => {
        const { place, pids } = beside;
        const filesd = await pids(FILESD);
        // More than netd has under way at once, some of them left half way.
        const path = "/workspace/raw?path=web/big.bin";
        const one = async (at: number): Promise<boolean> => {
            const answer = await as(place, "owner", path);
            if (at % 5 === 0) {
                await answer.body!.cancel();
                return isBeside(answer);
            }
            return isBeside(answer) && (await answer.arrayBuffer()).byteLength === BIG.length;
        };
        const whole: boolean[] = [];
        for (let at = 0; at < 260; at += 20) {
            whole.push(...(await Promise.all(Array.from({ length: 20 }, (_, more) => one(at + more)))));
        }
        expect(whole.filter((good) => !good)).toEqual([]);
        expect(isBeside(await raw(place, "owner", "web/index.html"))).toBe(true);
        expect([filesd.length, await pids(FILESD)]).toEqual([1, filesd]);
    },
    60_000,
);

test.skipIf(!built.runs)(
    built.title("a new file is there once it is whole, and sent again meanwhile it is not undone by the end of the first try"),
    async () => {
        const { place } = beside;
        const path = join(place.root, "web/again.txt");
        const stopped = new AbortController();
        const begun = Promise.withResolvers<void>();
        const half = new ReadableStream<Uint8Array>({
            start: (controller) => controller.enqueue(new Uint8Array(500_000)),
            pull: async (controller) => {
                begun.resolve();
                await new Promise((resolve) => stopped.signal.addEventListener("abort", resolve));
                controller.error(new Error("the browser is gone"));
            },
        });
        const upload = "/workspace/upload?path=web/again.txt";
        const first = as(place, "owner", upload, { method: "POST", body: half, signal: stopped.signal, duplex: "half" } as Parameters<
            typeof as
        >[3]).catch(() => undefined);
        await begun.promise;
        await sleep(300);
        // On a disk that keeps no file without a name, what has arrived is there under a hidden one.
        expect((await readdir(join(place.root, "web"))).filter((name) => name.startsWith("again"))).toEqual([]);
        const second = await as(place, "owner", upload, { method: "POST", body: "all of it" });
        expect([second.status, isBeside(second), await readFile(path, "utf8")]).toEqual([200, true, "all of it"]);
        stopped.abort();
        await first;
        await sleep(300);
        expect(await readFile(path, "utf8")).toBe("all of it");
        await rm(path);
    },
    30_000,
);

// Uploads that stay half sent until `stop`.
const slowUploads = async (place: FilesPlace, count: number, path: (at: number) => string): Promise<{ readonly stop: () => Promise<void> }> => {
    const stopped = new AbortController();
    const under = Array.from({ length: count }, (_, at) => {
        const begun = Promise.withResolvers<void>();
        const body = new ReadableStream<Uint8Array>({
            start: (controller) => controller.enqueue(new Uint8Array(1_000)),
            pull: async (controller) => {
                begun.resolve();
                await new Promise((resolve) => stopped.signal.addEventListener("abort", resolve));
                controller.error(new Error("the browser is gone"));
            },
        });
        const ask = { method: "POST", body, signal: stopped.signal, duplex: "half" } as Parameters<typeof as>[3];
        const send = async (): Promise<void> => {
            const answer = await as(place, "owner", `/workspace/upload?${new URLSearchParams({ path: path(at) })}`, ask);
            await answer.arrayBuffer();
        };
        const ended = send().catch(() => undefined);
        return { begun: begun.promise, ended };
    });
    await Promise.all(under.map(({ begun, ended }) => Promise.race([begun, ended])));
    await sleep(500);
    return {
        stop: async () => {
            stopped.abort();
            await Promise.all(under.map(({ ended }) => ended));
        },
    };
};

test.skipIf(!built.runs)(
    built.title("who sends slowly keeps nobody else from the disk"),
    async () => {
        const { place } = beside;
        // More than may be at one disk at once.
        const slow = await slowUploads(place, 180, (at) => `web/slow-${at}.txt`);
        try {
            for (let at = 0; at < 10; at++) {
                const answer = await raw(place, "owner", "web/index.html");
                expect([answer.status, isBeside(answer)]).toEqual([200, true]);
            }
        } finally {
            await slow.stop();
        }
        await until(
            "nothing of them to be left",
            async () => !(await readdir(join(place.root, "web"))).some((name) => name.includes("slow-")),
        );
    },
    60_000,
);

test.skipIf(!built.runs)(
    built.title("with nothing left to open files with, filesd leaves people to the daemon and nobody waiting"),
    async () => {
        const { place, pids } = beside;
        const filesd = await pids(FILESD);
        const allow = (files: number): void => void execFileSync("prlimit", ["--pid", String(filesd[0]), `--nofile=${files}:`]);
        allow(24);
        // Connections that say nothing, as many as leave no room for another.
        const socket = (await readFile(`/proc/${filesd[0]}/cmdline`, "utf8")).split("\0")[1] ?? "";
        const silent = Array.from({ length: 40 }, () => connect(socket).on("error", () => undefined));
        await sleep(300);
        try {
            // At once, so that they do not all find a connection netd had before.
            const paths = Array.from({ length: 5 }, () => ["web/index.html", "web/big.bin", "docs/guide.md"]).flat();
            const answers = paths.map(async (path) => {
                const answer = await as(place, "owner", `/workspace/raw?${new URLSearchParams({ path })}`, { signal: AbortSignal.timeout(5_000) });
                return [path, answer.status, (await answer.arrayBuffer()).byteLength > 0];
            });
            expect(await Promise.all(answers)).toEqual(paths.map((path) => [path, 200, true]));
        } finally {
            for (const one of silent) {
                one.destroy();
            }
            allow(1024);
        }
        await until("filesd to serve again", async () => isBeside(await raw(place, "owner", "web/index.html")), 5_000);
        // A path that would take more than one request's share is the daemon's, and says so as it does.
        const deep = `web/${"app/../".repeat(500)}index.html`;
        expect((await raw(place, "owner", deep)).status).toBe((await raw(alone.place, "owner", deep)).status);
        expect(await pids(FILESD)).toEqual(filesd);
    },
    60_000,
);

test.skipIf(!built.runs)(
    built.title("a session past its end is let in as long as the daemon lets it in, one request after another"),
    async () => {
        const secret = Buffer.from((await readFile(join(world.history, "session-secret"), "utf8")).trim(), "base64url");
        const [head, body] = world.signedIn("owner").token.split(".") as [string, string];
        const claims = { ...(JSON.parse(Buffer.from(body, "base64url").toString()) as object), exp: Math.floor(Date.now() / 1000) - 10 };
        const said = `${head}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}`;
        const token = `${said}.${createHmac("sha256", secret).update(said).digest("base64url")}`;
        for (let at = 0; at < 4; at++) {
            const statuses = await Promise.all(
                [beside, alone].map(async ({ place }) => {
                    const ask = { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(4_000) };
                    return (await place.send("/workspace/raw?path=web/index.html", ask)).status;
                }),
            );
            expect(statuses).toEqual([200, 200]);
        }
    },
    40_000,
);

test.skipIf(!built.runs)(
    built.title("a ticket ends with who asked for it"),
    async () => {
        const { place } = beside;
        const ticket = (await mediaTicket(place, "editor", "web/notes.md")).body.ticket;
        const opens = async (): Promise<number> => (await place.send(`/workspace/media?path=web/notes.md&ticket=${ticket}`)).status;
        expect(await opens()).toBe(200);
        const grant = { email: PEOPLE.editor, tier: "writer", areas: ["web/", "docs/"], agents: "off", edit: ["docs/"] };
        expect(
            (await as(place, "owner", "/members", { method: "POST", body: JSON.stringify(grant), headers: { "content-type": "application/json" } }))
                .status,
        ).toBe(200);
        expect(await opens()).toBe(401);
    },
    30_000,
);

test.skipIf(!built.runs)(
    built.title("while reads are written down, every one is the daemon's"),
    async () => {
        const { place } = beside;
        await writeFile(join(place.history, RECORD_READS), "");
        // Turned on by hand here; its own route says so at once. By then every answer netd had is ten seconds old.
        await until("netd to ask again", async () => !isBeside(await raw(place, "owner", "web/index.html")), 15_000);
        expect(isBeside(await as(place, "owner", "/workspace/children?path=web"))).toBe(false);
        await rm(join(place.history, RECORD_READS));
        await until("filesd to serve again", async () => isBeside(await raw(place, "owner", "web/index.html")), 15_000);
    },
    40_000,
);

// What each kind of request comes to while there is no daemon to ask.
const servesWithoutTheDaemon = async (place: FilesPlace, held: { readonly media: string; readonly download: string }): Promise<void> => {
    const within = { signal: AbortSignal.timeout(4_000) };
    const read = await as(place, "owner", "/workspace/raw?path=web/big.bin", within);
    expect([read.status, Buffer.from(await read.arrayBuffer()).equals(BIG)]).toEqual([200, true]);
    expect((await (await as(place, "writer", "/workspace/children?path=web", within)).json()) as object).toMatchObject({ hidden: 0 });
    expect((await (await as(place, "viewer", "/workspace/file?path=docs/guide.md", within)).json()) as object).toMatchObject({
        content: "one\ntwo\nthree\n",
    });
    expect(
        (await as(place, "writer", "/workspace/upload?path=web/without.txt", { ...within, method: "POST", body: "saved without it" })).status,
    ).toBe(200);
    expect(await readFile(join(place.root, "web/without.txt"), "utf8")).toBe("saved without it");
    expect((await place.send(`/workspace/media?path=web/big.bin&ticket=${held.media}`, { ...within, headers: { range: "bytes=0-9" } })).status).toBe(
        206,
    );
    expect((await place.send(`/workspace/download?ticket=${held.download}`, within)).status).toBe(200);
};

// What waits for the daemon rather than being let through without it: gone unanswered for as long as is waited here.
const isHeld = async (asked: (signal: AbortSignal) => Promise<Response>): Promise<boolean> => {
    try {
        const answer = await asked(AbortSignal.timeout(1_500));
        return answer.status >= 500;
    } catch {
        return true;
    }
};

const warmed = async (place: FilesPlace): Promise<{ readonly media: string; readonly download: string }> => {
    const media = (await mediaTicket(place, "owner", "web/big.bin")).body.ticket;
    const download = (await downloadTicket(place, "owner", ["web/app"])).body.ticket;
    for (const person of ["owner", "writer", "viewer"] as const) {
        await raw(place, person, person === "viewer" ? "docs/guide.md" : "web/index.html");
    }
    await place.send(`/workspace/media?path=web/big.bin&ticket=${media}`, { headers: { range: "bytes=0-0" } });
    await place.send(`/workspace/download?ticket=${download}`);
    return { media, download };
};

test.skipIf(!built.runs)(
    built.title("a daemon that hangs leaves everybody's files open, and lets nobody new in"),
    async () => {
        const { place, pids } = beside;
        const [daemon] = await pids(DAEMON);
        const held = await warmed(place);
        const spent = proofOf(place.signedIn("writer").token, place.signedIn("writer").device!);
        const withProof = (proof: string, signal?: AbortSignal): Promise<Response> =>
            place.send("/workspace/raw?path=web/index.html", {
                headers: { authorization: `Bearer ${place.signedIn("writer").token}`, [SESSION_PROOF_HEADER]: proof },
                ...(signal === undefined ? {} : { signal }),
            });
        process.kill(daemon!, "SIGSTOP");
        try {
            await servesWithoutTheDaemon(place, held);
            expect((await withProof(spent)).status).toBe(200);
            expect(await isHeld((signal) => withProof(spent, signal))).toBe(true);
            const stranger = await place.mint("stranger@example.com");
            expect(
                await isHeld((signal) =>
                    place.send("/workspace/raw?path=web/index.html", { headers: { authorization: `Bearer ${stranger}` }, signal }),
                ),
            ).toBe(true);
            expect(await isHeld((signal) => as(place, "writer", "/workspace/raw?path=finance/payroll.csv", { signal }))).toBe(true);
            expect(await isHeld((signal) => as(place, "viewer", "/workspace/upload?path=docs/x.md", { method: "POST", body: "x", signal }))).toBe(
                true,
            );
            expect(existsSync(join(place.root, "docs/x.md"))).toBe(false);
        } finally {
            process.kill(daemon!, "SIGCONT");
        }
        // The proof netd took is taken for the daemon too.
        await until("the daemon to answer", async () => (await as(place, "writer", "/workspace/thumb?path=web/logo.png")).status !== 502);
        const thumb = await place.send("/workspace/thumb?path=web/logo.png", {
            headers: { authorization: `Bearer ${place.signedIn("writer").token}`, [SESSION_PROOF_HEADER]: spent },
        });
        expect(thumb.status).toBe(401);
    },
    60_000,
);

test.skipIf(!built.runs)(
    built.title("a daemon that is killed and stays gone leaves files open, and hears of what was saved once it is back"),
    async () => {
        const { place, pids } = beside;
        const held = await warmed(place);
        await writeFile(join(place.history, STAY_DOWN), "");
        const [daemon] = await pids(DAEMON);
        process.kill(daemon!, "SIGKILL");
        await sleep(300);
        const heard = (await readFile(join(place.history, HEARD_WRITES), "utf8")).length;
        await servesWithoutTheDaemon(place, held);
        await rm(join(place.history, STAY_DOWN));
        await until("the daemon to be back", async () => (await as(place, "owner", "/workspace/thumb?path=web/index.html")).status === 415);
        await until("it to hear of the save", async () => (await readFile(join(place.history, HEARD_WRITES), "utf8")).length > heard);
        expect(isBeside(await raw(place, "owner", "web/index.html"))).toBe(true);
    },
    90_000,
);

test.skipIf(!built.runs)(
    built.title("a filesd that is killed costs no request, and is back a moment later"),
    async () => {
        const { place, pids } = beside;
        const [filesd] = await pids(FILESD);
        process.kill(filesd!, "SIGKILL");
        for (let asked = 0; asked < 20; asked += 1) {
            const answer = await raw(place, "owner", "web/index.html");
            expect([asked, answer.status, await answer.text()]).toEqual([asked, 200, "<h1>hello</h1>\n"]);
        }
        await until("filesd to be back", async () => isBeside(await raw(place, "owner", "web/index.html")), 10_000);
        expect((await pids(FILESD))[0]).not.toBe(filesd);
    },
    40_000,
);

test.skipIf(!built.runs)(
    built.title("one that will not start leaves every file with the daemon, and is said once"),
    async () => {
        const broken = await running(world, join(world.history, "run-broken"), { parts: "filesd", filesd: "/usr/bin/false" });
        try {
            // Long enough for netd to have tried it again more than once.
            await sleep(1_000);
            const answers = await Promise.all(Array.from({ length: 10 }, () => raw(broken.place, "owner", "web/index.html")));
            expect(answers.map((answer) => [answer.status, isBeside(answer)])).toEqual(answers.map(() => [200, false]));
            expect(broken.said().split("filesd").length - 1).toBeLessThanOrEqual(2);
        } finally {
            await broken.stop();
        }
    },
    60_000,
);
