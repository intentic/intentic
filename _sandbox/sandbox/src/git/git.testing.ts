import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { createLogger } from "../logger.js";

// Real repositories for the git and history suites. Nothing here is removed again: `suites` gives each run a temp
// directory of its own and takes it away whole.

const exec = promisify(execFile);

export const silentLogger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

export const tempDir = (): Promise<string> => mkdtemp(join(tmpdir(), "git-"));

const IDENTITY = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

/** What git prints in `cwd`, as the person at a terminal there would run it. */
export const sh = async (cwd: string, ...args: string[]): Promise<string> =>
    (await exec("git", ["-C", cwd, ...args], { env: { ...process.env, ...IDENTITY } })).stdout.trim();

/** Writes each file, its folders made; undefined deletes one. */
export const write = async (dir: string, files: Record<string, string | undefined>): Promise<void> => {
    for (const [path, content] of Object.entries(files)) {
        const at = join(dir, path);
        if (content === undefined) {
            await rm(at, { force: true });
        } else {
            await mkdir(dirname(at), { recursive: true });
            await writeFile(at, content);
        }
    }
};

/** Commits everything in the checkout, `files` written first; answers the commit. */
export const commit = async (dir: string, files: Record<string, string | undefined> = {}, message = "change"): Promise<string> => {
    await write(dir, files);
    await sh(dir, "add", "-A");
    await sh(dir, "commit", "-q", "--allow-empty", "-m", message);
    return sh(dir, "rev-parse", "HEAD");
};

/** A repository on `main` with one commit, `init`, its git dir elsewhere when `gitDir` says so. */
export const newRepo = async (dir: string, files: Record<string, string> = { "readme.md": "v1\n" }, gitDir?: string): Promise<string> => {
    await mkdir(dir, { recursive: true });
    await sh(dir, "init", "-q", "--initial-branch=main", ...(gitDir === undefined ? [] : [`--separate-git-dir=${gitDir}`]));
    await commit(dir, files, "init");
    return dir;
};

/** A bare `origin` holding one commit on `main`, a clone of it, and another writer's clone. */
export const published = async (): Promise<{ readonly origin: string; readonly clone: string; readonly theirs: string }> => {
    const base = await tempDir();
    await newRepo(join(base, "source"));
    await sh(base, "clone", "-q", "--bare", "source", "origin");
    const [origin, clone, theirs] = [join(base, "origin"), join(base, "clone"), join(base, "theirs")];
    for (const dir of [clone, theirs]) {
        await sh(base, "clone", "-q", origin, dir);
    }
    return { origin, clone, theirs };
};

/** Another writer's commit, pushed to the origin's `main`. */
export const pushTheirs = async (theirs: string, files: Record<string, string>, message = "theirs"): Promise<string> => {
    await sh(theirs, "pull", "-q", "--ff-only");
    const sha = await commit(theirs, files, message);
    await sh(theirs, "push", "-q", "origin", "main");
    return sha;
};
