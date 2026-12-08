import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sweepOrphanedOutputs } from "./orphaned-outputs.js";

let base: string;
let main: string;
let worktreesRoot: string;

const put = (path: string, text = "x"): void => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
};

const git = (cwd: string, ...args: string[]): void => {
    execFileSync("git", ["-C", cwd, ...args], {
        env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
    });
};

const logger = { info: () => {}, warn: () => {} };
const sweep = () => sweepOrphanedOutputs({ main, worktreesRoot, logger });

// The workspace's own repo at the top and a nested project repo, `intent`, as the main checkout holds them: a live
// package, the leftovers of one removed from the repo, one landed but not yet committed, and a scratch project the repo
// ignores wholesale.
beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "orphaned-outputs-"));
    main = join(base, "work");
    worktreesRoot = join(base, "worktrees");
    mkdirSync(worktreesRoot, { recursive: true });
    git(base, "init", "-q", "work");
    put(join(main, ".gitignore"), "node_modules/\ndist/\nscratch/\n");
    put(join(main, "README.md"));
    git(main, "add", "-A");
    git(main, "commit", "-qm", "root");
    const intent = join(main, "intent");
    git(main, "init", "-q", "intent");
    put(join(intent, ".gitignore"), "node_modules/\ndist/\n.turbo/\n");
    put(join(intent, "_sandbox/live/package.json"), "{}");
    put(join(intent, "_sandbox/removed/package.json"), "{}");
    git(intent, "add", "-A");
    git(intent, "commit", "-qm", "packages");
    git(intent, "rm", "-q", "-r", "_sandbox/removed");
    git(intent, "commit", "-qm", "removed");
    for (const pkg of ["live", "removed", "landed"]) {
        put(join(intent, `_sandbox/${pkg}/node_modules/dep/index.js`));
        put(join(intent, `_sandbox/${pkg}/dist/index.js`));
    }
    // Other ignored leftovers of the removed package are not the sweep's: only its installs and builds go.
    put(join(intent, "_sandbox/removed/.turbo/log"));
    // Landed uncommitted: untracked, not ignored, and very much there.
    put(join(intent, "_sandbox/landed/package.json"), "{}");
    put(join(intent, "node_modules/dep/index.js"));
    put(join(main, "scratch/proj/package.json"), "{}");
    put(join(main, "scratch/proj/node_modules/dep/index.js"));
    // The reference shelf is not the workspace's to sweep, whatever its clones hold.
    put(join(main, "refs/sdk/pkg/node_modules/dep/index.js"));
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

test("removes the installs and builds of a package gone from its repo, and nothing else", async () => {
    const pass = await sweep();

    expect(pass).toEqual({ removed: ["intent/_sandbox/removed/dist", "intent/_sandbox/removed/node_modules"], kept: [], failed: [] });
    const intent = join(main, "intent");
    expect(existsSync(join(intent, "_sandbox/removed/node_modules"))).toBe(false);
    expect(existsSync(join(intent, "_sandbox/removed/dist"))).toBe(false);
    expect(existsSync(join(intent, "_sandbox/removed/.turbo/log"))).toBe(true);
    for (const kept of [
        "intent/_sandbox/live/node_modules/dep/index.js",
        "intent/_sandbox/live/dist/index.js",
        "intent/_sandbox/landed/node_modules/dep/index.js",
        "intent/_sandbox/landed/dist/index.js",
        "intent/node_modules/dep/index.js",
        "scratch/proj/node_modules/dep/index.js",
        "refs/sdk/pkg/node_modules/dep/index.js",
    ]) {
        expect(existsSync(join(main, kept))).toBe(true);
    }
    // A second pass finds nothing left to do.
    expect(await sweep()).toEqual({ removed: [], kept: [], failed: [] });
});

// A branch cut before the removal still has the package, and its turns read the main checkout's installs through the
// mirror; a checkout holding only the mount points an earlier turn made does not carry it.
test("keeps a removed package's outputs while a conversation's checkout still carries the package", async () => {
    put(join(worktreesRoot, "old-branch/intent/_sandbox/removed/package.json"), "{}");
    mkdirSync(join(worktreesRoot, "ghosted/intent/_sandbox/removed/node_modules"), { recursive: true });

    expect(await sweep()).toEqual({ removed: [], kept: ["intent/_sandbox/removed/dist", "intent/_sandbox/removed/node_modules"], failed: [] });
    expect(existsSync(join(main, "intent/_sandbox/removed/node_modules/dep/index.js"))).toBe(true);

    rmSync(join(worktreesRoot, "old-branch"), { recursive: true, force: true });
    expect((await sweep()).removed).toEqual(["intent/_sandbox/removed/dist", "intent/_sandbox/removed/node_modules"]);
});

test("a git that cannot answer keeps everything", async () => {
    const pass = await sweepOrphanedOutputs({ main, worktreesRoot, logger, git: () => Promise.reject(new Error("no git")) });
    expect(pass).toEqual({ removed: [], kept: [], failed: [] });
    expect(existsSync(join(main, "intent/_sandbox/removed/node_modules/dep/index.js"))).toBe(true);
});
