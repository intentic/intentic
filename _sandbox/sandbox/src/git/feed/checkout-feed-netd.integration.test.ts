import { type ChildProcess, execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { observeGitCommands } from "@intentic/base/git";
import { repoRoot } from "@intentic/constants/node";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { connectNetd, type NetdLink } from "../../netd/netd-link.js";
import { turnShellEdits } from "../../agent/tools/agent-shell-edits.js";
import { statusPaths } from "../changes/changes.js";
import { ignoredOutputsOf } from "../changes/ignored-outputs.js";
import { commit, newRepo, sh, tempDir, write } from "../git.testing.js";
import { netdCheckoutFeed, useCheckoutFeed } from "./checkout-feed.js";

// The daemon's reads against the real netd's change feed: this test is the Node netd supervises, over the same
// socket, and a status taken while the checkout's count stands still spawns no git.

// The netd built in the checkout, or the one INTENTIC_NETD_BINARY names. CI's blood-check job builds it and runs this
// file as its `netd` lane (checks.yml); the verify jobs build no Blood, so there it stands down.
const NETD = process.env["INTENTIC_NETD_BINARY"] ?? join(repoRoot(import.meta.url), "_sandbox/netd/dist-bin/intentic-netd");
const built = requires(existsSync(NETD), `netd's build at ${NETD} (_tools/blood/build.sh linux-x64 netd.main _sandbox/netd/dist-bin/intentic-netd)`, { lane: "netd" });

let netd: ChildProcess;
let link: NetdLink;

beforeAll(async () => {
    if (!built.runs) {
        return;
    }
    const runDir = await tempDir();
    netd = spawn(NETD, ["--run-dir", runDir, "--", "sleep", "3600"], { stdio: "ignore", env: { ...process.env, NETD_LOG: "warn" } });
    // The socket file appears at bind(), a moment before netd listen()s on it: dialled until one is taken.
    link = await waitFor(
        () =>
            connectNetd({
                path: join(runDir, "netd.sock"),
                answer: () => Promise.reject(new Error("not asked here")),
                onTunnel: () => undefined,
                onClose: () => undefined,
                onFault: () => undefined,
            }),
        SETTLES,
    );
    link.tell({ kind: "hello", build: "test", pid: process.pid });
    useCheckoutFeed(netdCheckoutFeed(link));
});

afterAll(() => {
    useCheckoutFeed(undefined);
    observeGitCommands(() => undefined);
    link?.close();
    netd?.kill("SIGKILL");
});

// How many gits ran in `dir` for one read, and the read once it takes none: netd walks a checkout beside the syncs, and
// moves its count once more when a walk is done.
const countedIn = (dir: string) => {
    let runs = 0;
    observeGitCommands(({ dir: at }) => void (runs += at === dir ? 1 : 0));
    const cost = async (read: () => Promise<unknown>): Promise<number> => {
        const before = runs;
        await read();
        return runs - before;
    };
    return { cost, settled: (read: () => Promise<unknown>) => waitFor(async () => expect(await cost(read)).toBe(0), SETTLES) };
};

// What a review keeps the ignored rows of a checkout by (git/changes/ignored-outputs.ts): they are listed again when an
// ignored entry comes or goes beside watched files, and what a listed folder holds is read off the disk each time.
test.skipIf(!built.runs)(built.title("an ignored file or folder that comes or goes is listed, and what an ignored folder holds is always read afresh"), async () => {
    const base = await tempDir();
    const [dir, main] = [join(base, "copy"), join(base, "main")];
    for (const repo of [dir, main]) {
        await write(repo, { "docs/a.txt": "a\n", ".gitignore": "out/\n*.pdf\n" });
        await sh(repo, "init", "-q");
    }
    const outputs = async (): Promise<string[]> => (await ignoredOutputsOf(dir, main, [])).paths.map(({ path }) => path);
    const { cost, settled } = countedIn(dir);
    await settled(outputs);
    await write(dir, { "docs/report.pdf": "report" });
    expect(await outputs()).toEqual(["docs/report.pdf"]);
    await mkdir(join(dir, "out"));
    await write(dir, { "out/one.mp4": "one" });
    expect(await outputs()).toEqual(["docs/report.pdf", "out/one.mp4"]);
    await settled(outputs);
    await write(dir, { "out/two.mp4": "two" });
    expect(await cost(async () => expect(await outputs()).toEqual(["docs/report.pdf", "out/one.mp4", "out/two.mp4"]))).toBe(0);
    await write(dir, { "docs/report.pdf": undefined });
    await rm(join(dir, "out"), { recursive: true });
    expect(await outputs()).toEqual([]);
    await write(dir, { ".gitignore": "*.zip\n", "docs/bundle.zip": "zip" });
    expect(await outputs()).toEqual(["docs/bundle.zip"]);
});

test.skipIf(!built.runs)(built.title("an unchanged checkout's status is read once, and a write makes the next read git again"), async () => {
    const dir = await tempDir();
    await sh(dir, "init", "-q");
    await write(dir, { "a.txt": "a\n" });
    const { cost, settled } = countedIn(dir);
    await settled(() => statusPaths(dir));
    await write(dir, { "b.txt": "b\n" });
    expect(await cost(async () => expect((await statusPaths(dir)).toSorted()).toEqual(["a.txt", "b.txt"]))).toBe(1);
});

// Every conversation has a worktree of the one repository: a commit in one had each of the others' status read again.
test.skipIf(!built.runs)(built.title("a commit on one worktree's branch leaves the statuses of the others kept"), async () => {
    const main = await newRepo(join(await tempDir(), "main"));
    const [a, b] = [`${main}-a`, `${main}-b`];
    for (const dir of [a, b]) {
        await sh(main, "worktree", "add", "-q", "-b", `agent/${dir === a ? "a" : "b"}`, dir);
    }
    for (const dir of [main, a, b]) {
        await countedIn(dir).settled(() => statusPaths(dir));
    }
    const costs = async (): Promise<number[]> => {
        const spent: number[] = [];
        for (const dir of [main, a, b]) {
            spent.push(await countedIn(dir).cost(() => statusPaths(dir)));
        }
        return spent;
    };
    await commit(a, { "a.txt": "a\n" });
    expect(await costs()).toEqual([0, 1, 0]);
    await sh(main, "update-ref", "refs/heads/agent/b", "agent/a");
    expect(await costs()).toEqual([0, 0, 1]);
});

test.skipIf(!built.runs)(built.title("a command that only reads costs no git, and every way a shell writes a file is still seen"), async () => {
    const dir = await newRepo(join(await tempDir(), "work"), { "a.ts": "one\n", "b.ts": "one\n", "c.ts": "one\n" });
    await write(dir, { "a.ts": "two\n" });
    const scan = turnShellEdits(dir, "/work");
    const { cost, settled } = countedIn(dir);
    const shell = async (script: string): Promise<readonly string[]> => {
        // Files are timed by a clock that ticks, some milliseconds behind.
        await Bun.sleep(25);
        const since = Date.now();
        await Bun.sleep(25);
        await promisify(execFile)("sh", ["-c", script], { cwd: dir });
        return scan(since);
    };
    await settled(() => shell("true"));
    expect(await cost(() => shell("cat a.ts; ls -la; git log -1; git --no-optional-locks status"))).toBe(0);
    for (const [script, path] of [
        ["sed -i s/two/three/ a.ts", "a.ts"],
        ["echo more >> a.ts", "a.ts"],
        ["cat > b.ts <<'EOF'\nnew\nEOF", "b.ts"],
        ["mkdir -p deep/er && echo new > deep/er/d.ts", "deep/er/d.ts"],
        ["echo more >> deep/er/d.ts", "deep/er/d.ts"],
        ["mv c.ts deep/moved.ts", "deep/moved.ts"],
        ["chmod +x b.ts", "b.ts"],
    ] as const) {
        expect(await shell(script)).toEqual([`/work/${path}`]);
        expect(await cost(async () => expect(await shell("cat a.ts")).toEqual([]))).toBe(0);
    }
});
