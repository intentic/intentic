import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultGit } from "@intentic/base/git";
import { createGitdClient } from "../../src/git/gitd-client.js";
import { compile, compiler } from "./compile.js";

// Parity, safety (ASAN+UBSAN) and benchmark suite for native/gitd.c: compares gitd's rev_parse, trees_of,
// is_ancestor, merge_base, and list_refs byte-for-byte against real `git` on synthetic repos (loose objects,
// packed objects with OFS_DELTA, commit-graph, linked worktrees, branches, merges, unrelated histories, live ref
// updates after caching), then times it on a packed 20-commit history. The history is built here, never read from this
// checkout: CI's is one commit deep.

const git = (cwd: string, ...args: string[]): string =>
    execFileSync("git", ["-c", "user.email=test@test", "-c", "user.name=test", ...args], { cwd, encoding: "utf8" }).trim();

const waitForSocket = async (socketPath: string): Promise<void> => {
    for (let i = 0; i < 100; i += 1) {
        if (existsSync(socketPath)) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`gitd did not bind socket ${socketPath} in time`);
};

const cc = compiler();
const describeNative = process.platform === "linux" && cc !== undefined ? describe : describe.skip;

describeNative("native gitd read engine", () => {
    let dir: string;
    let optBin: string;

    beforeAll(() => {
        dir = mkdtempSync(join(tmpdir(), "gitd-test-"));
        optBin = join(dir, "gitd");
        compile(cc ?? "cc", "gitd.c", optBin, ["-ldl"]);
    }, 30_000);

    afterAll(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    test("matches real git on loose, packed, commit-graph, linked worktree, merge, unrelated history and live ref updates", async () => {
        const repo = join(dir, "repo");
        const wt = join(dir, "wt");
        mkdirSync(repo, { recursive: true });
        git(repo, "init", "-q", "-b", "main");

        // Build a non-trivial history: main -> branch-a & branch-b -> merge -> more commits -> unrelated orphan branch.
        writeFileSync(join(repo, "a.txt"), "base content line 1\n".repeat(100));
        git(repo, "add", "a.txt");
        git(repo, "commit", "-q", "-m", "root");
        const cRoot = git(repo, "rev-parse", "HEAD");

        writeFileSync(join(repo, "a.txt"), `${"base content line 1\n".repeat(100)}main 1\n`);
        git(repo, "commit", "-q", "-am", "main 1");
        const cMain1 = git(repo, "rev-parse", "HEAD");

        git(repo, "checkout", "-q", "-b", "agent/alpha", cRoot);
        writeFileSync(join(repo, "alpha.txt"), "alpha 1\n".repeat(50));
        git(repo, "add", "alpha.txt");
        git(repo, "commit", "-q", "-m", "alpha 1");
        const cAlpha1 = git(repo, "rev-parse", "HEAD");

        writeFileSync(join(repo, "alpha.txt"), `${"alpha 1\n".repeat(50)}alpha 2\n`);
        git(repo, "commit", "-q", "-am", "alpha 2");
        const cAlpha2 = git(repo, "rev-parse", "HEAD");

        git(repo, "checkout", "-q", "main");
        git(repo, "merge", "-q", "--no-ff", "-m", "merge alpha", "agent/alpha");
        const cMerge = git(repo, "rev-parse", "HEAD");

        git(repo, "checkout", "-q", "--orphan", "agent/orphan");
        git(repo, "rm", "-rfq", ".");
        writeFileSync(join(repo, "orphan.txt"), "unrelated\n");
        git(repo, "add", "orphan.txt");
        git(repo, "commit", "-q", "-m", "orphan");
        const cOrphan = git(repo, "rev-parse", "HEAD");

        git(repo, "checkout", "-q", "main");
        git(repo, "worktree", "add", "-q", "-b", "agent/beta", wt, cMain1);
        writeFileSync(join(wt, "beta.txt"), "beta work\n");
        git(wt, "add", "beta.txt");
        git(wt, "commit", "-q", "-m", "beta 1");
        const cBeta1 = git(wt, "rev-parse", "HEAD");

        const sock = join(dir, "parity.sock");
        const proc: ChildProcess = spawn(optBin, ["--socket", sock, "--idle-ms", "60000"], { stdio: ["ignore", "ignore", "pipe"] });
        let stderr = "";
        proc.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
        });

        const client = createGitdClient({ binaryPath: optBin, socketPath: sock, autoSpawn: false });
        try {
            await waitForSocket(sock);
            expect(await client.ping()).toBe(proc.pid);

            const verifyAll = async (targetDir: string, hasCommitGraph: boolean): Promise<void> => {
                // rev_parse
                expect(await client.revParse(targetDir, "HEAD")).toBe(git(targetDir, "rev-parse", "HEAD"));
                expect(await client.revParse(targetDir, "main")).toBe(cMerge);
                expect(await client.revParse(targetDir, "refs/heads/agent/alpha")).toBe(cAlpha2);
                expect(await client.revParse(targetDir, `${cMerge}^{tree}`)).toBe(git(targetDir, "rev-parse", `${cMerge}^{tree}`));

                // trees_of (batch)
                const commits = [cRoot, cMain1, cAlpha1, cAlpha2, cMerge, cOrphan, cBeta1];
                const expectedTrees = commits.map((sha) => git(targetDir, "rev-parse", `${sha}^{tree}`));
                expect(await client.treesOf(targetDir, commits)).toEqual(expectedTrees);

                // is_ancestor
                expect(await client.isAncestor(targetDir, cRoot, cMerge)).toBe(true);
                expect(await client.isAncestor(targetDir, cAlpha1, cMerge)).toBe(true);
                expect(await client.isAncestor(targetDir, cMain1, cBeta1)).toBe(true);
                expect(await client.isAncestor(targetDir, cMerge, cRoot)).toBe(false);
                expect(await client.isAncestor(targetDir, cAlpha2, cBeta1)).toBe(false);
                expect(await client.isAncestor(targetDir, cOrphan, cMerge)).toBe(false);

                // merge_base: direct-ancestor fast path works without commit-graph; diverged histories use commit-graph
                // (returning undefined to fall back to `git merge-base` when no commit-graph exists).
                expect(await client.mergeBase(targetDir, cRoot, cMerge)).toEqual({ base: cRoot });
                if (hasCommitGraph) {
                    expect(await client.mergeBase(targetDir, cMerge, cBeta1)).toEqual({ base: cMain1 });
                    expect(await client.mergeBase(targetDir, cAlpha2, cMain1)).toEqual({ base: cRoot });
                    expect(await client.mergeBase(targetDir, cMerge, cOrphan)).toEqual({ base: undefined });
                } else {
                    expect(await client.mergeBase(targetDir, cMerge, cBeta1)).toBeUndefined();
                }

                // list_refs
                const refs = await client.listRefs(targetDir, ["refs/heads/agent/"]);
                const got = new Map(refs ?? []);
                expect(got.get("refs/heads/agent/alpha")).toBe(cAlpha2);
                expect(got.get("refs/heads/agent/beta")).toBe(cBeta1);
                expect(got.get("refs/heads/agent/orphan")).toBe(cOrphan);
            };

            // 1. Loose objects, no commit-graph yet (both main repo and linked worktree!)
            await verifyAll(repo, false);
            await verifyAll(wt, false);

            // 2. Pack objects (triggers OFS_DELTA) + build commit-graph, then re-verify live cache invalidation!
            git(repo, "gc", "-q");
            git(repo, "commit-graph", "write", "--reachable");
            await verifyAll(repo, true);
            await verifyAll(wt, true);

            // 3. New commit after caching (tests stat invalidation of refs, packed-refs, and ODB)
            writeFileSync(join(repo, "after.txt"), "fresh commit\n");
            git(repo, "add", "after.txt");
            git(repo, "commit", "-q", "-m", "after pack");
            const cAfter = git(repo, "rev-parse", "HEAD");
            expect(await client.revParse(repo, "HEAD")).toBe(cAfter);
            expect(await client.treesOf(repo, [cAfter])).toEqual([git(repo, "rev-parse", `${cAfter}^{tree}`)]);
            expect(await client.isAncestor(repo, cMerge, cAfter)).toBe(true);
            // Update commit-graph and confirm gitd refreshes its mmap automatically
            git(repo, "commit-graph", "write", "--reachable");
            expect(await client.mergeBase(repo, cAfter, cBeta1)).toEqual({ base: cMain1 });
        } finally {
            client.close();
            proc.kill("SIGTERM");
            await new Promise<void>((resolve) => proc.once("exit", () => resolve()));
        }
        // Zero ASAN/UBSAN complaints on clean shutdown
        expect(stderr).toBe("");
    });

    test("matches real git on a packed history of 20 commits and beats subprocess git by >5x", async () => {
        const repo = join(dir, "history");
        mkdirSync(repo, { recursive: true });
        git(repo, "init", "-q", "-b", "main");
        for (let i = 0; i < 20; i += 1) {
            writeFileSync(join(repo, "a.txt"), `${"shared line\n".repeat(200)}revision ${i}\n`);
            git(repo, "add", "a.txt");
            git(repo, "commit", "-q", "-m", `revision ${i}`);
        }
        git(repo, "gc", "-q");
        git(repo, "commit-graph", "write", "--reachable");
        const shas = git(repo, "rev-list", "HEAD").split("\n");
        expect(shas).toHaveLength(20);

        const sock = join(dir, "opt.sock");
        const proc = spawn(optBin, ["--socket", sock, "--idle-ms", "60000"], { stdio: "ignore" });
        const client = createGitdClient({ binaryPath: optBin, socketPath: sock, autoSpawn: false });
        try {
            await waitForSocket(sock);

            // Parity check across all 20 commits
            const expectedTrees = (await defaultGit(repo, ["rev-parse", ...shas.map((s) => `${s}^{tree}`)])).stdout.trim().split("\n");
            expect(await client.treesOf(repo, shas)).toEqual(expectedTrees);

            for (let i = 0; i < Math.min(10, shas.length - 1); i += 1) {
                const newer = shas[i]!;
                const older = shas[i + 1]!;
                const expectedBase = git(repo, "merge-base", newer, older);
                expect(await client.mergeBase(repo, newer, older)).toEqual({ base: expectedBase });
                expect(await client.isAncestor(repo, older, newer)).toBe(true);
                expect(await client.isAncestor(repo, newer, older)).toBe(false);
            }

            // Warm micro-benchmark (50 calls each)
            const head = shas[0]!;
            const mid = shas[Math.floor(shas.length / 2)]!;
            const t0 = performance.now();
            for (let i = 0; i < 50; i += 1) {
                await client.treesOf(repo, [head, mid]);
                await client.isAncestor(repo, mid, head);
                await client.mergeBase(repo, head, mid);
            }
            const gitdMs = performance.now() - t0;

            const t1 = performance.now();
            for (let i = 0; i < 5; i += 1) {
                await defaultGit(repo, ["rev-parse", `${head}^{tree}`, `${mid}^{tree}`]);
                await defaultGit(repo, ["merge-base", "--is-ancestor", mid, head]);
                await defaultGit(repo, ["merge-base", head, mid]);
            }
            const gitMsPer50 = (performance.now() - t1) * 10;
            // gitd should be dramatically faster than spawning 150 git subprocesses
            expect(gitdMs).toBeLessThan(gitMsPer50 / 5);
        } finally {
            client.close();
            proc.kill("SIGTERM");
            await new Promise<void>((resolve) => proc.once("exit", () => resolve()));
        }
    });
});
