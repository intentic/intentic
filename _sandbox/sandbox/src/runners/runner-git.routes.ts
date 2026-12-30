import { type ChildProcess, execFile, spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { promisify } from "node:util";
import { createGunzip } from "node:zlib";
import type { Context } from "hono";
import type { Services } from "../composition.js";
import { repoGitDir } from "../workspace/layout/git-layout.js";
import { bearerPeer } from "../peers/peer-store.js";
import { nodeStream, webStream } from "@intentic/base/web-stream";
import { defaultGit, GIT_SAFETY_ARGS } from "@intentic/base/git";
import { repoAndSubmodule } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { childOf, isStore, type MainSide, makeStore } from "../git/gitlinks/submodule-place.js";
import { defineRawRoutes } from "../http/raw-route-server.js";

// Smart-HTTP git door: one repo's real git dir served for a runner's stock git fetch/push. No protocol lives here, each
// route spawns git's own --stateless-rpc half and moves bytes. Auth is the runner's bearer token; push safety is git's
// own denyCurrentBranch=refuse, so a runner pushes to refs/runner-incoming/<id> instead of the checked-out branch.

// How long an rpc may move no byte either way before it is ended. Never how long it takes: until 2026-12-28 the whole of it
// had ten minutes, and a runner's first download took nine of them, on a link that a little slower would have been cut off
// each time and started over from nothing. A git still working says so every five seconds (its own keepalive).
const GIT_STALL_MS = 3 * 60 * 1000;

// How much of a failed rpc's stderr the daemon's log carries, from its start.
const STDERR_LOGGED = 2000;

const execFileAsync = promisify(execFile);

const SERVICES = new Set(["git-upload-pack", "git-receive-pack"]);

// Ends git once nothing has moved for `stallMs`; `moved` is called by every byte. Gone with git itself.
const endsWhenStalled = (child: ChildProcess, stallMs: number): { readonly moved: () => void } => {
    const timer = setTimeout(() => child.kill(), stallMs);
    child.once("close", () => clearTimeout(timer));
    child.once("error", () => clearTimeout(timer));
    const moved = (): void => {
        if (child.exitCode === null && child.signalCode === null) {
            timer.refresh();
        }
    };
    child.stdout?.on("data", moved);
    return { moved };
};

// What git says, after `head`, at the pace the runner reads it. A runner that hangs up ends git with it.
const answerOf = (child: ChildProcess & { readonly stdout: Readable }, service: string, kind: "advertisement" | "result", head = ""): Response => {
    const out = new PassThrough();
    out.write(head);
    child.stdout.pipe(out);
    child.once("error", (error) => out.destroy(error));
    out.once("close", () => {
        if (!out.readableEnded) {
            child.kill();
        }
    });
    return new Response(webStream<Uint8Array>(Readable.toWeb(out)), {
        headers: { "content-type": `application/x-${service}-${kind}`, "cache-control": "no-cache" },
    });
};

// Two parent shapes: a container parent keeps every repo's git dir on /history; a local parent never reshapes the
// user's repos, so git itself is asked where the dir is. Traversal is closed in both arms.
const repoDirOf = async (services: Services, c: Context, service: string): Promise<string | undefined> => {
    const { repo, names } = repoAndSubmodule(decodeURIComponent(c.req.param("repo") ?? ""));
    if (repo === "") {
        return undefined;
    }
    const gitDir = await gitDirOfRepo(services, repo);
    if (gitDir === undefined || names.length === 0) {
        return gitDir;
    }
    return submoduleDirOf({ dir: join(services.workspace.root, repo), store: gitDir }, names, service === "git-receive-pack");
};

// The repository a submodule is kept in (git/gitlinks/submodule-place.ts), one level a name. A push may be the first this
// sandbox hears of one, which an agent added on the runner.
const submoduleDirOf = async (repo: MainSide, names: readonly string[], make: boolean): Promise<string | undefined> => {
    let main = repo;
    for (const name of names) {
        const side = await childOf(main, undefined, name, defaultGit);
        if (side === undefined) {
            return undefined;
        }
        if (make) {
            // one that can have no place here is answered as one that is not here.
            await makeStore(main, side, { like: main.store }, defaultGit).catch(() => undefined);
        }
        if (!(await isStore(side.store))) {
            return undefined;
        }
        main = side;
    }
    return main.store;
};

const gitDirOfRepo = async (services: Services, repo: string): Promise<string | undefined> => {
    const relocated = repoGitDir(services.config.historyRoot, repo);
    try {
        await access(relocated);
        return relocated;
    } catch {
        // Not the container shape; ask git where this repo's dir actually is.
    }
    const root = services.workspace.root;
    const workingDir = repo === "root" ? root : resolve(root, repo);
    if (workingDir !== root && !workingDir.startsWith(`${root}/`)) {
        return undefined;
    }
    try {
        const { stdout } = await execFileAsync("git", ["-C", workingDir, "rev-parse", "--absolute-git-dir"]);
        return stdout.trim() === "" ? undefined : stdout.trim();
    } catch {
        return undefined;
    }
};

// git's length-prefixed pkt-line framing; only ASCII service names pass through, so byteLength stays exact.
const pktLine = (text: string): string => `${(text.length + 4).toString(16).padStart(4, "0")}${text}`;

// Forwards the client's protocol-v2 header as an env var to the spawned git, so a v2-capable client stays v2.
const gitEnv = (c: Context): NodeJS.ProcessEnv => {
    const protocol = c.req.header("git-protocol");
    return protocol === undefined ? process.env : { ...process.env, GIT_PROTOCOL: protocol };
};

const rpcArgs = (service: string, gitDir: string, advertise: boolean): string[] => [
    // Stated explicitly though it's the default: a future git or stray config file could move the default.
    ...(service === "git-receive-pack" ? ["-c", "receive.denyCurrentBranch=refuse"] : []),
    // A runner's first download leaves out big old files and brings them after (mirror/first-download.ts).
    ...(service === "git-upload-pack" ? ["-c", "uploadpack.allowFilter=true"] : []),
    // A push into the workspace's repository runs none of its hooks (pre-receive, update, reference-transaction).
    ...GIT_SAFETY_ARGS,
    service.replace(/^git-/, ""),
    "--stateless-rpc",
    ...(advertise ? ["--advertise-refs"] : []),
    gitDir,
];

// GET /info/refs: opens both flows, service-prefixed per the smart-HTTP spec (a `# service=` pkt-line, a flush, then
// git's advertisement).
export const createRunnerGitRefsRoute =
    (services: Services, stallMs = GIT_STALL_MS) =>
    async (c: Context): Promise<Response> => {
        const runner = await bearerPeer(services.runners, c);
        if (typeof runner !== "string") {
            return runner;
        }
        const service = c.req.query("service") ?? "";
        if (!SERVICES.has(service)) {
            return c.json({ error: "unknown service, this door speaks git smart HTTP" }, 400);
        }
        const gitDir = await repoDirOf(services, c, service);
        if (gitDir === undefined) {
            return c.json({ error: "no such repository" }, 404);
        }
        const child = spawn("git", rpcArgs(service, gitDir, true), { stdio: ["ignore", "pipe", "pipe"], env: gitEnv(c) });
        endsWhenStalled(child, stallMs);
        // Nobody reads why an advertisement failed; left unread, a full pipe would hold git.
        child.stderr.resume();
        return answerOf(child, service, "advertisement", `${pktLine(`# service=${service}\n`)}0000`);
    };

// POST /git-upload-pack or /git-receive-pack: the (optionally gunzipped) body is the client's half; the child's stdout
// streams back the answer.
export const createRunnerGitRpcRoute =
    (services: Services, service: "git-upload-pack" | "git-receive-pack", stallMs = GIT_STALL_MS) =>
    async (c: Context): Promise<Response> => {
        const runner = await bearerPeer(services.runners, c);
        if (typeof runner !== "string") {
            return runner;
        }
        const gitDir = await repoDirOf(services, c, service);
        if (gitDir === undefined) {
            return c.json({ error: "no such repository" }, 404);
        }
        const raw = c.req.raw.body;
        if (raw === null) {
            return c.json({ error: "empty request" }, 400);
        }
        const child = spawn("git", rpcArgs(service, gitDir, false), { stdio: ["pipe", "pipe", "pipe"], env: gitEnv(c) });
        const { moved } = endsWhenStalled(child, stallMs);
        // Logged only: the refusal itself already reaches the client in-protocol, this is for the daemon's log. Read to
        // the end so the pipe never fills, but kept only up to what is logged, however long the rpc talks.
        let stderr = "";
        child.stderr.on("data", (chunk: Buffer) => {
            if (stderr.length < STDERR_LOGGED) {
                stderr += chunk.toString();
            }
        });
        child.on("close", (code) => {
            if (code !== 0) {
                services.logger.warn({ runner, service, code, stderr: stderr.slice(0, STDERR_LOGGED) }, "runner git door: rpc exited non-zero");
            }
        });
        const request = Readable.fromWeb(nodeStream(raw));
        request.on("data", moved);
        const inbound = c.req.header("content-encoding") === "gzip" ? request.pipe(createGunzip()) : request;
        // A runner gone mid-request, and a git that ended before it read it all (EPIPE), are both answered by the exit above.
        request.on("error", () => child.kill());
        inbound.on("error", () => child.kill());
        child.stdin.on("error", () => undefined);
        inbound.pipe(child.stdin);
        return answerOf(child, service, "result");
    };

// The git door runners fetch and push through: stock smart HTTP off the real git dirs, per-request, own token.
export const runnerGitRawRoutes = defineRawRoutes((services: Services) => ({
    "GET /system/runners/git/{repo}/info/refs": createRunnerGitRefsRoute(services),
    "POST /system/runners/git/{repo}/git-upload-pack": createRunnerGitRpcRoute(services, "git-upload-pack"),
    "POST /system/runners/git/{repo}/git-receive-pack": createRunnerGitRpcRoute(services, "git-receive-pack"),
}));
