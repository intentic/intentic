import { type ServerType, serve } from "@hono/node-server";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { RUNNER_FILES_PACK_HEADER } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { type Handler, Hono } from "hono";
import type { AppEnv } from "../../app-env.js";
import { turnProof } from "../../seams/workload-stamp.js";
import type { DiskVerdict } from "../../system/resources/storage/disk-room/disk-room.js";
import { type BringDeps, relayBring } from "./bring.routes.js";
import { dropBrought } from "./brought-shelf.js";
import { parentFilesCall } from "./parent-files.js";
import { runnerFilesRawRoutes } from "./runner-files.routes.js";

/* `bring`, end to end over real HTTP and real files: the command in a turn's shell on a runner, that runner's daemon
   relaying it, and the parent's files door answering for a conversation it placed there. Two workspaces stand on disk, the
   parent's and the runner's, and every test reads what landed in the second. */

const BIN = join(packageRoot(import.meta.url), "bin", "bring");
const PLACED = "breeze-4vhr";
const PEER = "soda-snav";
const PRIVATE = "sealed-one";

let home: string;
let parentRoot: string;
let parentCheckouts: string;
let runnerRoot: string;
let brought: string;
let parent: ServerType;
let runner: ServerType;
// The runner's verdict on a pack of this size, and the parent it reaches; a test sets either.
let room: (bytes: number) => DiskVerdict;
let runnerParent: BringDeps["runnerParent"];

const write = (path: string, text: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
};

const listen = (app: Hono<AppEnv>): Promise<ServerType> =>
    new Promise((resolve) => {
        const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(server));
    });
// SAFETY: a server listening on TCP returns an AddressInfo.
const portOf = (server: ServerType): number => (server.address() as AddressInfo).port;

const parentApp = (): Hono<AppEnv> => {
    const services = {
        runners: { verify: async (token: string | undefined) => (token === "omen-token" ? { kind: "enrolled", id: "omen" } : { kind: "unknown" }) },
        agents: {
            entry: (id: string) => ({
                id,
                placement: { kind: "worktree", ...(id === PLACED ? { runner: "omen" } : {}), repos: [] },
                identity: { people: ["owner@example.com"] },
                social: {},
                ...(id === PRIVATE ? { seal: { since: 1, readers: [{ email: "someone@example.com" }] } } : {}),
            }),
        },
        members: { list: async () => [] },
        ownerEmail: async () => "owner@example.com",
        workspace: { root: parentRoot },
        agentWorktrees: { conversationDir: (id: string) => join(parentCheckouts, id) },
        logger: { info: () => undefined, warn: () => undefined },
    };
    const app = new Hono<AppEnv>();
    // SAFETY: the door reads only the services stubbed above.
    for (const [route, handler] of Object.entries(runnerFilesRawRoutes(services as never))) {
        app.post(route.replace("POST ", ""), handler as Handler<AppEnv>);
    }
    return app;
};

const runnerApp = (): Hono<AppEnv> => {
    const deps: BringDeps = {
        get runnerParent() {
            return runnerParent;
        },
        room: async (bytes) => room(bytes),
    };
    const app = new Hono<AppEnv>();
    app.post("/bring/list", relayBring(deps, "list"));
    app.post("/bring/pack", relayBring(deps, "pack"));
    return app;
};

const enrolled = (parentUrl: string) => ({ current: { files: parentFilesCall({ parentUrl, id: "omen", token: "omen-token", enrolledAt: 0 }) } });

beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), "bring-"));
    parentRoot = join(home, "parent", "work");
    parentCheckouts = join(home, "parent", "worktrees");
    runnerRoot = join(home, "runner", "work");
    brought = join(home, "runner", "brought");
    mkdirSync(join(runnerRoot, "refs"), { recursive: true });
    mkdirSync(parentCheckouts, { recursive: true });
    write(join(home, "agent.token"), "agent-token\n");
    write(join(parentRoot, "refs/niri/README.md"), "niri\n");
    write(join(parentRoot, "refs/niri/src/main.rs"), "fn main() {}\n");
    write(join(parentRoot, "refs/niri/.git/HEAD"), "ref: refs/heads/main\n");
    parent = await listen(parentApp());
    runner = await listen(runnerApp());
    room = () => ({ allowed: true });
    runnerParent = enrolled(`http://127.0.0.1:${portOf(parent)}`);
});

afterEach(async () => {
    await Promise.all([parent, runner].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    rmSync(home, { recursive: true, force: true });
});

const bring = async (args: readonly string[], conversation = PLACED, cwd = runnerRoot): Promise<{ code: number | null; said: string }> => {
    const child = spawn(process.execPath.includes("bun") ? "node" : process.execPath, [BIN, ...args], {
        cwd,
        env: {
            PATH: process.env["PATH"],
            SANDBOX_PORT: String(portOf(runner)),
            INTENTIC_AGENT_TOKEN_PATH: join(home, "agent.token"),
            INTENTIC_TURN_OWNER: conversation,
            INTENTIC_TURN_PROOF: turnProof(conversation),
            WORKSPACE_ROOT: runnerRoot,
            INTENTIC_WORKTREES_ROOT: parentCheckouts,
            INTENTIC_BROUGHT_DIR: brought,
        },
    });
    let said = "";
    for (const stream of [child.stdout, child.stderr]) {
        stream.on("data", (chunk: Buffer) => {
            said += chunk.toString();
        });
    }
    return await new Promise((resolve) => child.once("close", (code) => resolve({ code, said })));
};

const here = (path: string): string => readFileSync(join(runnerRoot, path), "utf8");
// Nothing of an unfinished copy stays on the shelf.
const shelf = (): string[] => readdirSync(join(runnerRoot, "refs")).toSorted();

test("a reference comes whole to the same path: its files, links, dates and git history, readable by everyone", async () => {
    symlinkSync("src/main.rs", join(parentRoot, "refs/niri/entry.rs"));
    symlinkSync("/etc/hostname", join(parentRoot, "refs/niri/outside"));
    utimesSync(join(parentRoot, "refs/niri/README.md"), 1_700_000_000, 1_700_000_000);
    write(join(parentRoot, "refs/niri/odd name\n-x"), "odd");

    const { code, said } = await bring(["refs/niri"]);

    expect(said).toContain("6 files");
    expect(code).toBe(0);
    expect(here("refs/niri/README.md")).toBe("niri\n");
    expect(here("refs/niri/.git/HEAD")).toContain("refs/heads/main");
    expect(here("refs/niri/odd name\n-x")).toBe("odd");
    expect(readlinkSync(join(runnerRoot, "refs/niri/entry.rs"))).toBe("src/main.rs");
    expect(readlinkSync(join(runnerRoot, "refs/niri/outside"))).toBe("/etc/hostname");
    expect(statSync(join(runnerRoot, "refs/niri/README.md")).mtimeMs).toBe(1_700_000_000_000);
    expect(statSync(join(runnerRoot, "refs/niri")).mode & 0o777).toBe(0o755);
    expect(shelf()).toEqual([".brought", "niri"]);
});

test("the shelf is meant by `refs/…` wherever the shell stands, and an absolute path means the same", async () => {
    mkdirSync(join(runnerRoot, "app"));
    expect((await bring(["refs/niri/src"], PLACED, join(runnerRoot, "app"))).code).toBe(0);
    expect((await bring([join(runnerRoot, "refs/niri/README.md")])).code).toBe(0);
    expect(here("refs/niri/src/main.rs")).toContain("main");
    expect(here("refs/niri/README.md")).toBe("niri\n");
});

test("what is here already stays, only the missing comes, and --replace takes the sandbox's copy", async () => {
    write(join(runnerRoot, "refs/niri/README.md"), "mine\n");
    write(join(runnerRoot, "refs/niri/.git/HEAD"), "mine\n");
    write(join(parentRoot, "refs/niri/.git/packed-refs"), "theirs\n");

    const filled = await bring(["refs/niri"]);
    expect(filled).toEqual({ code: 0, said: expect.stringContaining("1 file, 13 B brought; what was here stayed") });
    expect(here("refs/niri/README.md")).toBe("mine\n");
    expect(here("refs/niri/src/main.rs")).toContain("main");
    // Two histories are never mixed.
    expect(readdirSync(join(runnerRoot, "refs/niri/.git"))).toEqual(["HEAD"]);
    // A clone a turn made here is not the command's to give back.
    expect(shelf()).toEqual(["niri"]);

    expect((await bring(["refs/niri"])).said).toContain("here already");
    write(join(runnerRoot, "refs/niri/only-here"), "x");
    expect((await bring(["refs/niri", "--replace"])).code).toBe(0);
    expect(here("refs/niri/README.md")).toBe("niri\n");
    expect(here("refs/niri/.git/packed-refs")).toBe("theirs\n");
    expect(shelf().filter((name) => name.startsWith(".bringing"))).toEqual([]);
    expect(existsSync(join(runnerRoot, "refs/niri/only-here"))).toBe(false);
});

test("keys and build output stay where they are, and are named", async () => {
    write(join(parentRoot, "refs/niri/.env"), "KEY=1");
    write(join(parentRoot, "refs/niri/node_modules/x/index.js"), "x");
    write(join(parentRoot, "refs/niri/target/CACHEDIR.TAG"), "Signature");
    write(join(parentRoot, "refs/niri/target/debug/niri"), "elf");

    const { said } = await bring(["refs/niri"]);

    expect(said).toContain("left there, they hold keys: .env");
    expect(said).toContain("node_modules, target");
    expect(readdirSync(join(runnerRoot, "refs/niri")).toSorted()).toEqual([".git", "README.md", "src"]);
});

test("over the limit nothing is sent, and the answer says where the bytes are", async () => {
    write(join(parentRoot, "refs/niri/.git/objects/pack/a.pack"), "p".repeat(5000));
    const refused = await bring(["refs/niri", "--limit", "1K"]);
    expect(refused.code).toBe(1);
    expect(refused.said).toContain("of it git history (--no-git leaves that out)");
    expect(refused.said).toContain("Largest in it: .git 5.0 KB");
    expect(shelf()).toEqual([]);

    expect((await bring(["refs/niri", "--limit", "1K", "--no-git"])).code).toBe(0);
    expect(existsSync(join(runnerRoot, "refs/niri/.git"))).toBe(false);
});

test("the shelf can be listed, and says what of it is here", async () => {
    write(join(parentRoot, "refs/bazzite/README.md"), "b");
    mkdirSync(join(runnerRoot, "refs/bazzite"));
    const { code, said } = await bring(["ls"]);
    expect(code).toBe(0);
    expect(said).toMatch(/B {2}bazzite\/ {2}\(here\)\n/u);
    expect(said).toMatch(/B {2}niri\/\n/u);
});

test("an artifact lands at its own path; a file nobody committed and a peer's checkout land aside", async () => {
    write(join(parentRoot, ".intentic/records/artifacts/audit/report.md"), "report");
    write(join(parentRoot, "data/local.csv"), "a,b");
    write(join(parentCheckouts, PEER, "app/src/new.ts"), "peer");

    expect((await bring([".intentic/records/artifacts/audit", "data/local.csv", join(parentCheckouts, PEER, "app/src")])).code).toBe(0);

    expect(here(".intentic/records/artifacts/audit/report.md")).toBe("report");
    expect(existsSync(join(runnerRoot, "data"))).toBe(false);
    expect(readFileSync(join(brought, "data/local.csv"), "utf8")).toBe("a,b");
    expect(readFileSync(join(brought, parentCheckouts, PEER, "app/src/new.ts"), "utf8")).toBe("peer");
    expect((await bring(["data/local.csv", "--to", "inputs"])).code).toBe(0);
    expect(here("inputs/local.csv")).toBe("a,b");
});

test("a runner is never given the sandbox's keys, its configuration, or a way out of the workspace", async () => {
    write(join(parentRoot, ".intentic/secrets/auth/vault.json"), "secret");
    write(join(parentRoot, ".intentic/identity/owner.json"), "secret");
    write(join(parentRoot, "app/.env"), "KEY=1");
    write(join(parentRoot, "app/.git/config"), "[core]");
    write(join(home, "parent/outside.txt"), "outside");
    symlinkSync("../.intentic/secrets", join(parentRoot, "refs/keys"));
    symlinkSync("../../outside.txt", join(parentRoot, "refs/out"));

    const asked = [".intentic/secrets", ".intentic/secrets/auth/vault.json", ".intentic/identity/owner.json", ".intentic", "app/.env", "app/.git", "refs/keys", "refs/keys/auth/vault.json", "refs/out"];
    for (const path of asked) {
        const { code, said } = await bring([path]);
        expect({ path, code, said }).toEqual({ path, code: 1, said: expect.stringContaining("is not handed to a runner") });
    }
    expect((await bring(["/etc/passwd"])).said).toContain("not inside the workspace");
    expect(shelf()).toEqual([]);
    expect(existsSync(brought)).toBe(false);
});

test("a private conversation's checkout reads as no checkout at all to one its people may not read", async () => {
    write(join(parentCheckouts, PRIVATE, "app/plan.md"), "private");
    const { code, said } = await bring([join(parentCheckouts, PRIVATE, "app/plan.md")]);
    expect({ code, said }).toEqual({ code: 1, said: expect.stringContaining("no conversation this one may read has a checkout there") });
    expect(existsSync(brought)).toBe(false);
});

test("a link that drops halfway leaves nothing behind, and what was here as it was", async () => {
    write(join(runnerRoot, "refs/niri/README.md"), "mine\n");
    const pack = { kind: "folder", files: 2, bytes: 1000, withheld: { count: 0, names: [] }, rebuilt: { count: 0, names: [] } };
    const broken = (): Response => {
        let sent = false;
        const body = new ReadableStream<Uint8Array>({
            pull: (controller) => {
                if (sent) {
                    controller.error(new Error("the tunnel closed"));
                    return;
                }
                sent = true;
                controller.enqueue(new Uint8Array([0x28, 0xb5, 0x2f, 0xfd]));
            },
        });
        return new Response(body, { headers: { [RUNNER_FILES_PACK_HEADER]: encodeURIComponent(JSON.stringify(pack)) } });
    };
    runnerParent = { current: { files: async () => ({ kind: "opened", response: broken() }) } };
    for (const args of [["refs/bazzite"], ["refs/niri"], ["refs/niri", "--replace"]]) {
        expect(await bring(args)).toEqual({ code: 2, said: expect.stringContaining("was not brought: the link to the sandbox dropped") });
    }
    expect(shelf()).toEqual(["niri"]);
    expect(readdirSync(join(runnerRoot, "refs/niri"))).toEqual(["README.md"]);
    expect(here("refs/niri/README.md")).toBe("mine\n");
});

test("a path that is nowhere, a whole checkout and a conversation of another runner's are each said as what they are", async () => {
    expect((await bring(["refs/nothing"])).said).toContain("not in the sandbox this runner works for either");
    mkdirSync(join(parentCheckouts, PEER));
    expect((await bring([join(parentCheckouts, PEER)])).said).toContain("whole checkout");
    expect((await bring(["refs/niri"], "never-placed")).said).toContain("this runner's own");
});

test("a runner without room drops the pack, and a parent away, too old, or absent is said", async () => {
    room = (bytes) => (bytes > 10 ? { allowed: false, code: "no-room", reason: "its disk has 1 GB free", leftBytes: 0 } : { allowed: true });
    expect(await bring(["refs/niri"])).toEqual({ code: 2, said: expect.stringContaining("no room for it: its disk has 1 GB free") });
    runnerParent = enrolled("http://127.0.0.1:1");
    expect(await bring(["refs/niri"])).toEqual({ code: 2, said: expect.stringContaining("did not answer") });
    runnerParent = enrolled(`http://127.0.0.1:${portOf(runner)}`);
    expect(await bring(["refs/niri"])).toEqual({ code: 1, said: expect.stringContaining("needs an update") });
    runnerParent = {};
    expect(await bring(["refs/niri"])).toEqual({ code: 1, said: expect.stringContaining("already at their own paths") });
    expect(shelf()).toEqual([]);
});

test("an idle runner gives back what was brought, never a clone made here", async () => {
    write(join(runnerRoot, "refs/own/README.md"), "own");
    write(join(runnerRoot, "refs/.bringing-dead/half"), "half");
    expect((await bring(["refs/niri"])).code).toBe(0);
    expect(await dropBrought(runnerRoot, 60_000)).toBe(0);
    expect(await dropBrought(runnerRoot, 60_000, Date.now() + 120_000)).toBe(2);
    expect(shelf()).toEqual([".brought", "own"]);
});
