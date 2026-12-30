import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { settleOnCopy } from "./index-settle.js";
import { defaultGit, type GitRunner } from "./runner.js";

// A settle writes the index of the checkout it was asked about, wherever that checkout keeps it.

const exec = promisify(execFile);
let base: string;
beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "intentic-settle-"));
});
afterEach(() => rm(base, { recursive: true, force: true }));

const sh = async (dir: string, ...args: string[]): Promise<string> => (await defaultGit(dir, args)).stdout.trim();
const verbs: string[] = [];
// Free to write the index it refreshed, as the settle's own runner is and defaultGit is not.
const git: GitRunner = (dir, args, env) => {
    verbs.push(args[0] ?? "");
    return exec("git", ["-C", dir, ...args], { env: { ...process.env, ...env } });
};

test("settles a clone, a linked worktree and a checkout with its git dir elsewhere, asking git only for the status", async () => {
    const [clone, linked, apart] = [join(base, "clone"), join(base, "linked"), join(base, "apart")];
    for (const [dir, flags] of [[clone, []], [apart, [`--separate-git-dir=${join(base, "apart.git")}`]]] as const) {
        await mkdir(dir);
        await sh(dir, "init", "-q", ...flags);
        await writeFile(join(dir, "a.ts"), "a\n");
        await sh(dir, "add", "-A");
        await sh(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "one");
    }
    await sh(clone, "worktree", "add", "-q", linked);

    for (const dir of [clone, linked, apart]) {
        // The same bytes under a new time: what the index holds of the file is stale until a status is written into it.
        await utimes(join(dir, "a.ts"), 1_700_000_000, 1_700_000_000);
        expect(await sh(dir, "diff-files", "--name-only")).toBe("a.ts");
        verbs.length = 0;
        expect(await settleOnCopy(git, dir)).toBe(true);
        expect(verbs).toEqual(["status"]);
        expect(await sh(dir, "diff-files", "--name-only")).toBe("");
        const index = await sh(dir, "rev-parse", "--path-format=absolute", "--git-path", "index");
        expect((await readdir(join(index, ".."))).filter((name) => name.startsWith("index"))).toEqual(["index"]);
    }
});

test("asks git where the index is for a folder inside a checkout", async () => {
    const [clone, inside] = [join(base, "clone"), join(base, "clone", "src")];
    await mkdir(inside, { recursive: true });
    await sh(clone, "init", "-q");
    await writeFile(join(inside, "a.ts"), "a\n");
    await sh(clone, "add", "-A");
    verbs.length = 0;
    expect(await settleOnCopy(git, inside)).toBe(true);
    expect(verbs).toEqual(["rev-parse", "status"]);
});

// One second for the file, the index and the edit, as a fast writer leaves them; `trustctime` is what no test can set back.
test("an edit of the same size, made in the second the index was written, is still one after the settle", async () => {
    const clone = join(base, "clone");
    await mkdir(clone);
    await sh(clone, "init", "-q");
    await sh(clone, "config", "core.trustctime", "false");
    const file = join(clone, "a.ts");
    await writeFile(file, "one\n");
    await utimes(file, 1_700_000_000, 1_700_000_000);
    await sh(clone, "add", "-A");
    await writeFile(file, "two\n");
    for (const path of [file, join(clone, ".git/index")]) {
        await utimes(path, 1_700_000_000, 1_700_000_000);
    }
    expect(await settleOnCopy(git, clone)).toBe(true);
    expect(await sh(clone, "diff-files", "--name-only")).toBe("a.ts");
});
