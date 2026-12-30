import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import { ensureRootRepo } from "../../../git/remote/root-repo.js";
import { createLogger } from "../../../logger.js";
import { createPerfTracker } from "../../../system/resources/perf.js";
import { workspacePaths } from "../../../workspace/workspace.js";
import { noIsolation } from "../isolation.testing.js";
import { type AgentWorktrees, type ConversationWorktree, createAgentWorktrees } from "../worktrees.js";

// Every repository here is a real one: whether a submodule works in a checkout, and in the main folder afterwards, is
// git's to say. The submodule's server is a folder that is deleted once the main folder holds it, so anything that asks
// it again fails.

export const exec = promisify(execFile);
export const sh = async (cwd: string, ...args: readonly string[]): Promise<string> =>
    (await exec("git", ["-c", "protocol.file.allow=always", "-c", "user.name=t", "-c", "user.email=t@t", "-C", cwd, ...args])).stdout.trim();
export const write = async (root: string, path: string, content: string): Promise<void> => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
};
export const read = (root: string, path: string): Promise<string> => readFile(join(root, path), "utf8");
export const commit = async (dir: string, message: string): Promise<string> => {
    await sh(dir, "add", "-A");
    await sh(dir, "commit", "-q", "-m", message);
    return sh(dir, "rev-parse", "HEAD");
};
/** `git status --porcelain`, a row each, its two status letters without the space git pads them with. */
export const status = async (dir: string): Promise<string[]> =>
    (await sh(dir, "status", "--porcelain")).split("\n").map((line) => line.trim()).filter((line) => line !== "");
export const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

const dirs: string[] = [];
export const removeWorlds = async (): Promise<void> => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
};

export const repository = async (dir: string, file: string): Promise<void> => {
    await mkdir(dir, { recursive: true });
    await sh(dir, "init", "-q", "-b", "main");
    await write(dir, file, `${file}\n`);
    await commit(dir, "first");
};

export interface World {
    readonly base: string;
    readonly work: string;
    readonly historyRoot: string;
    // The project, its submodule `libs/lib` and that one's own `deep`, in the main folder.
    readonly app: string;
    readonly lib: string;
    readonly worktrees: AgentWorktrees;
    readonly ensure: (id: string, recorded?: ConversationWorktree["repos"]) => Promise<ConversationWorktree & { readonly app: string; readonly lib: string }>;
}

export const world = async ({ withSubmodules = true } = {}): Promise<World> => {
    const base = await mkdtemp(join(tmpdir(), "submodules-"));
    dirs.push(base);
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    const remotes = join(base, "remotes");
    await repository(join(remotes, "deep"), "deep.ts");
    await repository(join(remotes, "lib"), "lib.ts");
    await sh(join(remotes, "lib"), "submodule", "add", "-q", join(remotes, "deep"), "deep");
    await commit(join(remotes, "lib"), "deep");
    await repository(join(remotes, "app"), "app.ts");
    await sh(join(remotes, "app"), "submodule", "add", "-q", join(remotes, "lib"), "libs/lib");
    await commit(join(remotes, "app"), "lib");
    await mkdir(work);
    await sh(work, "clone", "-q", ...(withSubmodules ? ["--recurse-submodules"] : []), join(remotes, "app"), "app");
    await rm(remotes, { recursive: true });
    const workspace = workspacePaths(work);
    await ensureRootRepo(workspace, historyRoot);
    await commit(work, "root").catch(() => undefined);
    const worktrees = createAgentWorktrees({
        workspace,
        worktreesRoot: join(historyRoot, "worktrees"),
        historyRoot,
        isolation: noIsolation(work, historyRoot),
        logger,
        perf: createPerfTracker(logger),
        relocateGitDirs: () => true,
    });
    const app = join(work, "app");
    return {
        base,
        work,
        historyRoot,
        app,
        lib: join(app, "libs/lib"),
        worktrees,
        ensure: async (id, recorded = []) => {
            const made = await worktrees.ensure(id, recorded);
            return { ...made, app: join(made.cwd, "app"), lib: join(made.cwd, "app/libs/lib") };
        },
    };
};

/**
 * `git submodule add` as a turn's jail leaves it: git finds the checkout at /work there, so the submodule's pointer and the way back are
 * relative to that, and its write to the shared config was refused.
 */
export const addAsTurn = async (app: string, url: string, path: string, repo = "app"): Promise<void> => {
    await sh(app, "submodule", "add", "-q", url, path);
    await sh(app, "submodule", "update", "-q", "--init", "--recursive", "--", path);
    const admin = await sh(app, "rev-parse", "--absolute-git-dir");
    const seen = async (at: string, seenAt: string, gitDir: string): Promise<void> => {
        await writeFile(join(at, ".git"), `gitdir: ${relative(seenAt, gitDir)}\n`);
        await sh("/", "config", "-f", join(gitDir, "config"), "core.worktree", relative(gitDir, seenAt));
    };
    const made = join(admin, "modules", path);
    if (await readFile(join(app, path, "deep/.git"), "utf8").then(() => true, () => false)) {
        await seen(join(app, path, "deep"), join("/work", repo, path, "deep"), join(made, "modules/deep"));
    }
    await seen(join(app, path), join("/work", repo, path), made);
    const shared = join(await sh(app, "rev-parse", "--git-common-dir"), "config");
    await sh("/", "config", "-f", shared, "--remove-section", `submodule.${path}`);
};
