import { type ChildProcess, execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { repoRoot } from "@intentic/constants/node";
import { observeGitCommands } from "@intentic/base/git";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { connectNetd, type NetdLink } from "../../netd/netd-link.js";
import { statusPaths } from "../changes/changes.js";
import { ignoredOutputsOf } from "../changes/ignored-outputs.js";
import { checkoutGeneration, netdCheckoutFeed, useCheckoutFeed } from "./checkout-feed.js";

// The daemon's reads against the real netd's change feed: this test is the Node netd supervises, over the same
// socket, and a status taken while the checkout's count stands still spawns no git.

const exec = promisify(execFile);
// INTENTIC_NETD_BINARY names a build outside the checkout's own target dir: CI's netd-check job, which builds netd
// with cargo into a cache directory, runs this file against that binary as its `netd` lane (ci.yml). The verify jobs
// build no Rust, so there it stands down.
const NETD = process.env["INTENTIC_NETD_BINARY"] ?? join(repoRoot(import.meta.url), "_sandbox/netd/target/debug/intentic-netd");
const built = requires(existsSync(NETD), `netd's debug build at ${NETD} (cargo build in _sandbox/netd)`, { lane: "netd" });

let runDir: string;
let netd: ChildProcess;
let link: NetdLink;

beforeAll(async () => {
    if (!built.runs) {
        return;
    }
    runDir = await mkdtemp(join(tmpdir(), "intentic-feed-netd-"));
    netd = spawn(NETD, ["--run-dir", runDir, "--", "sleep", "3600"], { stdio: "ignore", env: { ...process.env, NETD_LOG: "warn" } });
    // The socket file appears at bind(), a moment before netd listen()s on it, so a dial in between is refused rather
    // than missing: dial until one is taken, as netd's own test harness does, not until the file exists.
    const dial = async (deadline: number): Promise<NetdLink> => {
        try {
            return await connectNetd({
                path: join(runDir, "netd.sock"),
                answer: () => Promise.reject(new Error("not asked here")),
                onTunnel: () => undefined,
                onClose: () => undefined,
                onFault: () => undefined,
            });
        } catch (error) {
            if (Date.now() > deadline) {
                throw new Error("netd never took a connection on its control socket", { cause: error });
            }
            await new Promise((resolve) => setTimeout(resolve, 20));
            return dial(deadline);
        }
    };
    link = await dial(Date.now() + 10_000);
    link.tell({ kind: "hello", build: "test", pid: process.pid });
    useCheckoutFeed(netdCheckoutFeed(link));
});

afterAll(async () => {
    useCheckoutFeed(undefined);
    link?.close();
    netd?.kill("SIGKILL");
    if (runDir !== undefined) {
        await rm(runDir, { recursive: true, force: true });
    }
});

// What a review keeps the ignored rows of a checkout by (git/changes/ignored-outputs.ts): they are listed again when an
// ignored entry comes or goes beside watched files, and what a listed folder holds is read off the disk each time.
test.skipIf(!built.runs)(
    built.title("an ignored file or folder that comes or goes is listed, and what an ignored folder holds is always read afresh"),
    async () => {
        const base = await mkdtemp(join(tmpdir(), "intentic-feed-ignored-"));
        const [dir, main] = [join(base, "copy"), join(base, "main")];
        try {
            for (const repo of [dir, main]) {
                await exec("git", ["init", "-q", repo]);
                await mkdir(join(repo, "docs"));
                await writeFile(join(repo, "docs", "a.txt"), "a\n");
                await writeFile(join(repo, ".gitignore"), "out/\n*.pdf\n");
            }
            let runs = 0;
            observeGitCommands(({ dir: at }) => {
                runs += at === dir ? 1 : 0;
            });
            const outputs = async (): Promise<string[]> => (await ignoredOutputsOf(dir, main, [])).paths.map(({ path }) => path);
            expect(await outputs()).toEqual([]);
            await waitFor(async () => expect(await checkoutGeneration(dir)).toEqual(expect.any(Number)), SETTLES);
            await writeFile(join(dir, "docs", "report.pdf"), "report");
            expect(await outputs()).toEqual(["docs/report.pdf"]);
            await mkdir(join(dir, "out"));
            await writeFile(join(dir, "out", "one.mp4"), "one");
            expect(await outputs()).toEqual(["docs/report.pdf", "out/one.mp4"]);
            // netd walks for folders to watch after one appeared, which moves the count once more when it is done.
            await new Promise((resolve) => setTimeout(resolve, 200));
            await outputs();
            const settled = runs;
            await writeFile(join(dir, "out", "two.mp4"), "two");
            expect(await outputs()).toEqual(["docs/report.pdf", "out/one.mp4", "out/two.mp4"]);
            expect(runs).toBe(settled);
            await rm(join(dir, "docs", "report.pdf"));
            await rm(join(dir, "out"), { recursive: true });
            expect(await outputs()).toEqual([]);
            await writeFile(join(dir, ".gitignore"), "*.zip\n");
            await writeFile(join(dir, "docs", "bundle.zip"), "zip");
            expect(await outputs()).toEqual(["docs/bundle.zip"]);
        } finally {
            await rm(base, { recursive: true, force: true });
        }
    },
);

test.skipIf(!built.runs)(built.title("an unchanged checkout's status is read once, and a write makes the next read git again"), async () => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-feed-repo-"));
    try {
        await exec("git", ["-C", dir, "init", "-q"]);
        await writeFile(join(dir, "a.txt"), "a\n");
        const runs: string[] = [];
        observeGitCommands(({ dir: at }) => {
            if (at === dir) {
                runs.push(at);
            }
        });
        // The first read names the checkout; its count exists once netd has walked it. Asked through the feed the reads
        // use, as the daemon asks: a second feed would send netd a second watch, whose walk bumps the count whenever it
        // finishes (netd runs it beside the syncs, not in line with them), so a read after "settled" would see it move.
        expect(await statusPaths(dir)).toEqual(["a.txt"]);
        const deadline = Date.now() + 5_000;
        while ((await checkoutGeneration(dir)) === undefined) {
            expect(Date.now()).toBeLessThan(deadline);
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        await statusPaths(dir);
        const settled = runs.length;
        for (let read = 0; read < 5; read++) {
            expect(await statusPaths(dir)).toEqual(["a.txt"]);
        }
        expect(runs.length).toBe(settled);
        await writeFile(join(dir, "b.txt"), "b\n");
        expect((await statusPaths(dir)).toSorted()).toEqual(["a.txt", "b.txt"]);
        expect(runs.length).toBe(settled + 1);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
