import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, cp, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { sleep } from "@intentic/base/async";
import { defaultGit, gitInit, type GitRunner } from "@intentic/base/git";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { createLogger } from "../../../logger.js";
import { createPerfTracker } from "../../../system/resources/perf.js";
import type { HistorySpace } from "../../../system/resources/storage/checkout-space.js";
import { ensureRootRepo } from "../../../git/remote/root-repo.js";
import { repoGitDir } from "../../../workspace/layout/git-layout.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import { noIsolation } from "../isolation.testing.js";
import { createAgentWorktrees } from "../worktrees.js";
import { createSpareCheckouts, sparesRoot } from "./spare-checkouts.js";

// A conversation whose files came out of a spare must not be tellable from one whose files were written for it, whatever
// happened to the spare or the repository between, so most cases here start one conversation each way and compare them.

const exec = promisify(execFile);
const sh = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
const silently = () => createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const silent = silently();

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const commit = async (dir: string, message: string): Promise<void> => {
    await sh(dir, "add", "-A");
    await sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);
};

const put = async (dir: string, files: Readonly<Record<string, string>>): Promise<void> => {
    for (const [path, text] of Object.entries(files)) {
        await mkdir(path.endsWith("/") ? join(dir, path) : join(dir, path, ".."), { recursive: true });
        await (path.endsWith("/") ? undefined : writeFile(join(dir, path), text));
    }
};

const set = async ({ app }: { readonly app: string }, name: string, value: string): Promise<void> => {
    await sh(app, "config", name, value);
};

const CRLF = "*.crlf text eol=crlf\n";
const ROOMY: HistorySpace = { freeBytes: 900e9, totalBytes: 1000e9 };
const NOW = { refillMs: 0, bootMs: 0, busyMs: 10, worthMs: 0 };

// /work with a root repo and one nested one, `app`, both with their git dirs on /history.
const setup = async () => {
    const base = await mkdtemp(join(tmpdir(), "intentic-spares-"));
    tempDirs.push(base);
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    const app = join(work, "app");
    await mkdir(app, { recursive: true });
    await gitInit(app, repoGitDir(historyRoot, "app"));
    await put(app, {
        ".gitattributes": CRLF,
        ".gitignore": ".env\n",
        ".worktreeinclude": ".env\n",
        "windows.crlf": "a\nb\n",
        "src/deep/one.ts": "one\n",
        "src/deep/two.ts": "two\n",
        "src/gone/three.ts": "three\n",
        "bin/run": "#!/bin/sh\n",
        "becomes": "a file\n",
    });
    await chmod(join(app, "bin", "run"), 0o755);
    await symlink("src/deep/one.ts", join(app, "link"));
    await sh(app, "add", "-A");
    await commit(app, "app v1");
    await writeFile(join(app, ".env"), "SECRET=1\n");
    await ensureRootRepo(workspacePaths(work), historyRoot);
    await put(work, { "CLAUDE.md": "notes\n", "docs/a.md": "a\n" });
    await commit(work, "baseline");

    const said: { readonly level: string; readonly fields: Record<string, unknown>; readonly text: string }[] = [];
    const saying = (level: string) => (fields: Record<string, unknown>, text: string) => void said.push({ level, fields, text });
    const logger = Object.assign(silently(), { debug: saying("debug"), info: saying("info"), warn: saying("warn") });
    const heard = async (text: string, repo: string, times: number): Promise<void> => {
        await waitFor(() => expect(said.filter((line) => line.text.includes(text) && line.fields["repo"] === repo).length).toBeGreaterThanOrEqual(times), SETTLES);
    };
    const daemon = (kept: boolean, git: GitRunner = defaultGit, space: () => HistorySpace = () => ROOMY) =>
        createAgentWorktrees(
            {
                workspace: workspacePaths(work),
                worktreesRoot: join(historyRoot, "worktrees"),
                historyRoot,
                isolation: noIsolation(work, historyRoot),
                logger,
                perf: createPerfTracker(silent),
                relocateGitDirs: () => true,
                historySpace: async () => space(),
                spares: { kept: () => kept, busy: async () => false, waits: NOW },
            },
            git,
        );
    const spareOf = async (repo: string): Promise<string> => {
        const [name, ...others] = await readdir(join(sparesRoot(historyRoot), repo));
        expect(others).toEqual([]);
        return join(sparesRoot(historyRoot), repo, name ?? "none");
    };
    return {
        work,
        app,
        historyRoot,
        said,
        daemon,
        spareOf,
        ready: (repo: string, times = 1) => heard("is ready", repo, times),
        // A daemon that has a spare of both repositories, one conversation having started in them.
        withSpares: async (git?: GitRunner, space?: () => HistorySpace) => {
            const worktrees = daemon(true, git, space);
            await worktrees.prune(() => [], () => []);
            await worktrees.ensure("first", []);
            await Promise.all([heard("is ready", "root", 1), heard("is ready", "app", 1)]);
            return worktrees;
        },
    };
};

const everyPath = async (dir: string, below = ""): Promise<string[]> => {
    const entries = await readdir(join(dir, below), { withFileTypes: true });
    const paths = await Promise.all(
        entries.map(async (entry) => {
            const path = join(below, entry.name);
            return entry.isDirectory() ? [`${path}/`, ...(await everyPath(dir, path))] : [path];
        }),
    );
    return paths.flat().toSorted();
};

// Everything there is to a checkout but what names it: each path with its mode and contents, the index entry by entry, where
// it stands, its settings, and what git keeps of it.
const pictureOf = async (checkout: string, id: string) => {
    // Git numbers its record of a checkout by its folder's name, `app` for every one here.
    const nameless = (text: string): string =>
        text.replaceAll(id, "<id>").replaceAll(/\/worktrees\/app\d*(?=\n)/gu, "/worktrees/<app>").replaceAll(/ \d{10} [+-]\d{4}/gu, " <when>");
    const files = await Promise.all(
        (await everyPath(checkout)).map(async (path) => {
            const at = join(checkout, path);
            const { mode } = await lstat(at);
            const holds = path.endsWith("/") ? "" : (mode & 0o170000) === 0o120000 ? await readlink(at) : await readFile(at, "utf8");
            return `${path} ${mode.toString(8)} ${nameless(holds)}`;
        }),
    );
    const admin = await sh(checkout, "rev-parse", "--absolute-git-dir");
    const kept = (await everyPath(admin)).filter((path) => path !== "index" && !path.endsWith("/"));
    return {
        files,
        index: await sh(checkout, "ls-files", "-s", "-v", "-f"),
        status: await sh(checkout, "status", "--porcelain", "--ignored"),
        head: await sh(checkout, "rev-parse", "HEAD"),
        branch: nameless(await sh(checkout, "symbolic-ref", "HEAD")),
        settings: nameless(await sh(checkout, "config", "--list", "--show-origin")),
        // Half of a split index is named for what it holds, times and all.
        admin: await Promise.all(kept.map(async (path) => (path.startsWith("sharedindex.") ? "sharedindex" : `${path}: ${nameless(await readFile(join(admin, path), "utf8"))}`))),
    };
};

type Setup = Awaited<ReturnType<typeof setup>>;

// One conversation from `worktrees`, one from a daemon that keeps no spares, both from what main holds now.
const expectAlike = async ({ daemon }: Setup, worktrees: ReturnType<typeof createAgentWorktrees>): Promise<void> => {
    const theirs = await worktrees.ensure("spared", []);
    const ours = await daemon(false).ensure("written", []);
    expect(theirs.repos).toEqual(ours.repos);
    expect(theirs.repos.map(({ repo }) => repo)).toEqual(["root", "app"]);
    for (const { repo } of ours.repos) {
        const at = (id: string): string => worktrees.worktreeDir(id, repo);
        expect(await pictureOf(at("spared"), "spared")).toEqual(await pictureOf(at("written"), "written"));
    }
};

const mainMoves = async (app: string): Promise<void> => {
    await rm(join(app, "src", "gone"), { recursive: true });
    await rm(join(app, "becomes"));
    await put(app, { "src/deep/one.ts": "ONE\n", "becomes/a/folder.ts": "in it\n", "new/file.ts": "new\n", "windows.crlf": "a\nb\nc\n" });
    await chmod(join(app, "src", "deep", "two.ts"), 0o755);
    await sh(app, "update-index", "--chmod=+x", "src/deep/two.ts");
    await commit(app, "app v2");
};

test("a conversation started from a spare is the one it would have been without, main having moved since, and git never knew of the spare", async () => {
    const at = await setup();
    // An index git would keep in two files, one of them in the git dir of whichever checkout wrote it.
    await set(at, "core.splitIndex", "true");
    await set(at, "core.untrackedCache", "true");
    const worktrees = await at.withSpares();
    const records = await sh(at.app, "worktree", "list", "--porcelain");
    expect(records).not.toContain("spare-checkouts");
    expect(await worktrees.onDisk()).toEqual(new Set(["first"]));
    const spare = await at.spareOf("app");
    await mainMoves(at.app);

    await expectAlike(at, worktrees);

    expect(at.said.filter(({ level }) => level !== "debug").map(({ text }) => text)).not.toContainEqual(expect.stringContaining("spares:"));
    // Taken, not copied: what is left of it goes, and another is made.
    expect(existsSync(join(spare, "index"))).toBe(false);
    await at.ready("app", 2);
    expect(await at.spareOf("app")).not.toBe(spare);
    expect(await worktrees.giveBackSpares()).toBe(2);
    expect(await readdir(join(sparesRoot(at.historyRoot), "app"))).toEqual([]);
});

test("a spare is settled: its index is of a later second than every file it names", async () => {
    const at = await setup();
    await at.withSpares();
    const spare = await at.spareOf("app");
    const second = async (path: string): Promise<number> => Math.floor((await lstat(path)).mtimeMs / 1000);
    const files = (await everyPath(join(spare, "files"))).filter((path) => !path.endsWith("/"));
    const newest = Math.max(...(await Promise.all(files.map((path) => second(join(spare, "files", path))))));
    expect(await second(join(spare, "index"))).toBeGreaterThan(newest);
});

const DOUBTS: readonly (readonly [string, (at: Setup, spare: string) => Promise<void>])[] = [
    ["a file nobody tracks", (_, spare) => writeFile(join(spare, "files", "src", "stray.txt"), "stray\n")],
    ["an ignored file", (_, spare) => writeFile(join(spare, "files", ".env"), "SECRET=old\n")],
    ["an empty folder", (_, spare) => put(spare, { "files/src/empty/": "" })],
    ["a repository of its own", (_, spare) => put(spare, { "files/.git": "gitdir: /elsewhere\n" })],
    ["no index", (_, spare) => rm(join(spare, "index"))],
    ["an index cut short", async (_, spare) => writeFile(join(spare, "index"), (await readFile(join(spare, "index"))).subarray(0, 90))],
    ["nothing left of it", (_, spare) => rm(spare, { recursive: true })],
    [
        "attributes that changed on main",
        async ({ app }) => {
            await writeFile(join(app, ".gitattributes"), "*.ts text eol=crlf\n");
            await commit(app, "attributes");
        },
    ],
    ["a line ending setting that changed", (at) => set(at, "core.autocrlf", "true")],
    ["attributes of the repository's own that changed", async ({ app }) => writeFile(join(await sh(app, "rev-parse", "--absolute-git-dir"), "info", "attributes"), "*.ts text eol=crlf\n")],
    ["a filter set since", (at) => set(at, "filter.shout.smudge", "tr a-z A-Z")],
];

// Each case over a workspace of its own, all at once: a spare takes a second or two to settle.
const spoiled = async (cases: typeof DOUBTS): Promise<readonly (readonly [string, readonly string[]])[]> =>
    Promise.all(
        cases.map(async ([what, spoil]) => {
            const at = await setup();
            const worktrees = await at.withSpares();
            await spoil(at, await at.spareOf("app"));
            await expectAlike(at, worktrees);
            return [what, at.said.filter(({ text }) => text.includes("not used") || text.includes("not be used")).map(({ fields }) => String(fields["repo"]))] as const;
        }),
    );

test("a spare that holds what git did not write, or was written by other rules, is not used, and the conversation is as without one", async () => {
    expect(await spoiled(DOUBTS)).toEqual(DOUBTS.map(([what]) => [what, ["app"]]));
});

const MENDED: readonly (readonly [string, (at: Setup, spare: string) => Promise<void>])[] = [
    [
        "a file changed without its size or times",
        async (_, spare) => {
            const file = join(spare, "files", "src", "deep", "one.ts");
            const { atime, mtime } = await lstat(file);
            await writeFile(file, "eno\n");
            await utimes(file, atime, mtime);
        },
    ],
    ["a file deleted", (_, spare) => rm(join(spare, "files", "src", "deep", "one.ts"))],
    ["a file no longer executable", (_, spare) => chmod(join(spare, "files", "bin", "run"), 0o644)],
    [
        "files of a history main no longer has",
        async ({ app }) => {
            await sh(app, "checkout", "-q", "--orphan", "again");
            await sh(app, "rm", "-rfq", ".");
            await put(app, { ".gitattributes": CRLF, "src/deep/one.ts": "one\n", "other/x.ts": "x\n" });
            await commit(app, "another history");
            await sh(app, "branch", "-M", "main");
        },
    ],
    [
        "files of another repository that stood there",
        async ({ app, historyRoot }) => {
            await rm(app, { recursive: true });
            await rm(repoGitDir(historyRoot, "app"), { recursive: true });
            await mkdir(app);
            await gitInit(app, repoGitDir(historyRoot, "app"));
            await put(app, { ".gitattributes": CRLF, "src/deep/two.ts": "two\n", "src/deep/else.ts": "else\n" });
            await commit(app, "another repository");
        },
    ],
];

test("a spare with other files than the commit's is used, and the conversation is as without one", async () => {
    expect(await spoiled(MENDED)).toEqual(MENDED.map(([what]) => [what, []]));
});

test("a spare whose files will not become the commit's is emptied out again and the files written as without one", async () => {
    const at = await setup();
    let failing = false;
    const worktrees = await at.withSpares(async (dir, args, env) => {
        if (failing && args.includes("reset") && dir.endsWith("spared/app")) {
            failing = false;
            throw new Error("no such luck");
        }
        return defaultGit(dir, args, env);
    });
    await mainMoves(at.app);
    failing = true;
    await expectAlike(at, worktrees);
    expect(at.said.filter(({ text }) => text.includes("could not be used")).map(({ fields }) => fields["repo"])).toEqual(["app"]);
});

test("a start cut off with its spare half moved in is finished by the next one", async () => {
    const at = await setup();
    const worktrees = await at.withSpares();
    const spare = await at.spareOf("app");
    const kept = join(at.historyRoot, "kept");
    await cp(spare, kept, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    await mainMoves(at.app);
    // The record made and the index in, then only some of the files: what a killed daemon leaves between two renames.
    await sh(at.work, "worktree", "add", "-q", "-b", "agent/spared", worktrees.worktreeDir("spared", "root"));
    const target = worktrees.worktreeDir("spared", "app");
    await sh(at.app, "worktree", "add", "-q", "--no-checkout", "--lock", "--reason", "intentic: unfinished", "-b", "agent/spared", target);
    await rename(join(kept, "index"), join(await sh(target, "rev-parse", "--absolute-git-dir"), "index"));
    for (const name of ["src", "becomes", "bin"]) {
        await rename(join(kept, "files", name), join(target, name));
    }

    const next = at.daemon(true);
    expect(await next.attached("spared", "app")).toBe(false);
    await next.ensure("spared", []);
    const ours = await at.daemon(false).ensure("written", []);
    expect(ours.repos).toHaveLength(2);
    const [theirs, written] = [await pictureOf(target, "spared"), await pictureOf(worktrees.worktreeDir("written", "app"), "written")];
    expect({ ...theirs, admin: [] }).toEqual({ ...written, admin: [] });
});

test("a conversation with a branch of its own, or let into some folders only, takes no spare", async () => {
    const at = await setup();
    const worktrees = await at.withSpares();
    const spare = await at.spareOf("app");
    await sh(at.app, "branch", "agent/back");
    await worktrees.ensure("back", [], undefined, undefined, ["app"]);
    await worktrees.ensure("fenced", [], undefined, undefined, undefined, ["app/src"]);
    expect(await everyPath(worktrees.worktreeDir("fenced", "app"))).not.toContain("bin/run");
    expect(await at.spareOf("app")).toBe(spare);
    expect(existsSync(join(spare, "index"))).toBe(true);
});

test("of several starts at once one takes the spare, and all are as without one", async () => {
    const at = await setup();
    const worktrees = await at.withSpares();
    await mainMoves(at.app);
    const ids = ["burst-1", "burst-2", "burst-3", "burst-4"];
    await Promise.all(ids.map((id) => worktrees.ensure(id, [])));
    await at.daemon(false).ensure("written", []);
    const written = await pictureOf(worktrees.worktreeDir("written", "app"), "written");
    for (const id of ids) {
        expect(await pictureOf(worktrees.worktreeDir(id, "app"), id)).toEqual(written);
    }
});

test("a short disk gets no spare, and one it had is room for the next start", async () => {
    const at = await setup();
    let space: HistorySpace = { freeBytes: 14e9, totalBytes: 100e9 };
    const worktrees = at.daemon(true, defaultGit, () => space);
    await worktrees.prune(() => [], () => []);
    await worktrees.ensure("first", []);
    await sleep(300);
    expect(existsSync(join(sparesRoot(at.historyRoot), "app"))).toBe(false);
    expect(await worktrees.giveBackSpares()).toBe(0);
    space = ROOMY;
    await worktrees.ensure("second", []);
    await at.ready("app");
    expect(await worktrees.giveBackSpares()).toBeGreaterThan(0);
});

const spares = (at: Setup, more: Partial<Parameters<typeof createSpareCheckouts>[0]> = {}) =>
    createSpareCheckouts({
        historyRoot: at.historyRoot,
        mainDir: (repo) => join(at.work, repo),
        head: async (repo) => sh(join(at.work, repo), "rev-parse", "HEAD"),
        writing: () => false,
        git: defaultGit,
        logger: silent,
        perf: createPerfTracker(silent),
        space: async () => ROOMY,
        busy: async () => false,
        waits: NOW,
        ...more,
    });

const until = (what: () => boolean): Promise<void> => waitFor(() => expect(what()).toBe(true), SETTLES);

test("a boot removes what an earlier process left, spares only, and makes one again where there was one", async () => {
    const at = await setup();
    const root = sparesRoot(at.historyRoot);
    await put(root, {
        "app/0123abcd/files/old.ts": "old\n",
        "app/0123abce/files/.git": "gitdir: /somewhere\n",
        "app/0123abce/files/work.ts": "somebody's\n",
        "app/notes/kept.md": "not a spare\n",
        "gone/0123abcd/index": "",
    });
    const kept = spares(at);
    expect(await kept.fill("app", join(at.historyRoot, "nowhere"), "HEAD")).toBe(false);
    await sleep(100);
    // Nothing is made before the boot has looked.
    expect((await readdir(join(root, "app"))).toSorted()).toEqual(["0123abcd", "0123abce", "notes"]);

    await kept.start();

    await until(() => kept.bytes() > 0 && !existsSync(join(root, "gone")));
    expect(existsSync(join(root, "app", "0123abcd"))).toBe(false);
    expect(await readFile(join(root, "app", "0123abce", "files", "work.ts"), "utf8")).toBe("somebody's\n");
    expect(existsSync(join(root, "app", "notes", "kept.md"))).toBe(true);
    await kept.giveBack();
    expect(kept.bytes()).toBe(0);
});

test("a spare waits while a checkout is written or the machine is busy, and is dropped where the disk ran short meanwhile, when unused, or not worth having", async () => {
    const at = await setup();
    const folder = join(sparesRoot(at.historyRoot), "app");
    const nowhere = join(at.historyRoot, "nowhere");
    let writing = true;
    let busy = true;
    const waiting = spares(at, { writing: () => writing, busy: async () => busy });
    await waiting.start();
    await waiting.fill("app", nowhere, "HEAD");
    await sleep(100);
    writing = false;
    await sleep(100);
    expect(existsSync(folder)).toBe(false);
    busy = false;
    await until(() => waiting.bytes() > 0);
    await waiting.giveBack();

    let reads = 0;
    const short = spares(at, { space: async () => ((reads += 1) > 1 ? { freeBytes: 1e9, totalBytes: 100e9 } : ROOMY) });
    await short.start();
    await until(() => reads > 1 && !existsSync(folder));
    expect(short.bytes()).toBe(0);

    const unused = spares(at, { waits: { ...NOW, unusedMs: 50 } });
    await unused.start();
    await unused.fill("app", nowhere, "HEAD");
    await until(() => unused.bytes() > 0);
    await until(() => unused.bytes() === 0 && !existsSync(folder));

    let asked = 0;
    const quick = spares(at, {
        waits: { ...NOW, worthMs: 60_000 },
        head: async () => {
            asked += 1;
            return sh(at.app, "rev-parse", "HEAD");
        },
    });
    await quick.start();
    await quick.fill("app", nowhere, "HEAD");
    await until(() => asked > 0 && !existsSync(folder));
    await quick.fill("app", nowhere, "HEAD");
    await sleep(100);
    expect(asked).toBe(1);
});

// Two volumes wherever this runs in a container, or on Linux at all.
const MEMORY = "/dev/shm";

test.skipIf(!existsSync(MEMORY))("a repository whose git dir is on another volume is written as without a spare, and keeps none from then on", async () => {
    const at = await setup();
    const elsewhere = await mkdtemp(join(MEMORY, "intentic-spares-"));
    tempDirs.push(elsewhere);
    const kept = spares(at, { historyRoot: elsewhere });
    await put(sparesRoot(elsewhere), { "app/": "" });
    await kept.start();
    await until(() => kept.bytes() > 0);
    const target = join(at.historyRoot, "worktrees", "c1", "app");
    await sh(at.app, "worktree", "add", "-q", "--no-checkout", "-b", "agent/c1", target);

    expect(await kept.fill("app", target, await sh(at.app, "rev-parse", "HEAD"))).toBe(false);

    expect(await readdir(target)).toEqual([".git"]);
    expect(existsSync(join(await sh(target, "rev-parse", "--absolute-git-dir"), "index"))).toBe(false);
    await sleep(100);
    expect(kept.bytes()).toBe(0);
    expect(await readdir(join(sparesRoot(elsewhere), "app"))).toEqual([]);
});
