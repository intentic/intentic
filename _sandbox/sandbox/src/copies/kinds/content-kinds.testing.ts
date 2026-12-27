import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CopyJob, CopyPlan } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { silentLogger } from "../../git/git.testing.js";
import { type CopySandbox, copySandbox, ended, jobWhen, planFrom, until } from "../engine/engine.testing.js";
import type { CopyKind } from "../kind.js";
import { filesKind } from "./files-kind.js";
import { repoKind } from "./repo-kind.js";

// THE REAL CONTENT KINDS BETWEEN TWO SANDBOXES of temp directories, for suites: files and repositories made by hand on one
// side, copied over HTTP to the other. Integration suites only.

/** Git as a person here runs it, whatever this machine's own settings are. */
export const git = (dir: string, ...args: readonly string[]): string =>
    execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args],
        {
            cwd: dir,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
        },
    ).trim();

export const write = (root: string, files: Readonly<Record<string, string>>): void => {
    for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), content);
    }
};

/** A repository of one commit, its git dir where the daemon keeps it. */
export const makeRepo = async (sandbox: CopySandbox, id: string, files: Readonly<Record<string, string>>): Promise<string> => {
    const [dir, gitDir] = [join(sandbox.workspace, id), join(sandbox.root, "history/gits", encodeURIComponent(id))];
    await mkdir(dirname(gitDir), { recursive: true });
    await mkdir(dir, { recursive: true });
    git(dir, "init", "-q", `--separate-git-dir=${gitDir}`);
    write(dir, files);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "first");
    return dir;
};

export const contentSandbox = async (name: string): Promise<CopySandbox> =>
    await copySandbox(name, {
        kinds: ({ workspace }): readonly CopyKind[] => {
            const deps = {
                config: { workspaceRoot: workspace, historyRoot: join(workspace, "../history") },
                logger: silentLogger,
                history: { notifyUserWrite: () => undefined },
                agentWorktrees: { withRepoLock: async <T>(_: string, task: () => Promise<T>) => await task() },
            };
            // SAFETY: what these kinds read of the services is above.
            return [filesKind(deps as never), repoKind(deps as never)];
        },
    });

/** A plan with nothing left to measure. */
export const planned = async (to: CopySandbox, from: CopySandbox, credentials = true): Promise<CopyPlan> => {
    const { token } = await planFrom(to, from, credentials);
    let measured: CopyPlan | undefined;
    await until(async () => {
        const { plan } = await to.engine().state();
        measured = plan?.token === token && plan.measuring !== true ? plan : undefined;
        return measured !== undefined;
    });
    // SAFETY: `until` ends only once it is there.
    return measured as CopyPlan;
};

/** An item of a plan, as far as a suite asks about it. */
export const itemOf = (plan: CopyPlan, id: string): CopyPlan["items"][number] => {
    const item = plan.items.find((held) => held.id === id);
    if (item === undefined) {
        throw new Error(`no ${id} in ${plan.items.map((held) => held.id).join(", ")}`);
    }
    return item;
};

/** Copies these items and answers the job once it ended. */
export const copied = async (to: CopySandbox, plan: CopyPlan, items: readonly string[]): Promise<CopyJob> => {
    const { id } = await to.engine().start({ token: plan.token, items, credentials: plan.credentials }, undefined);
    return await jobWhen(to, id, ended);
};

/** Puts every item of a job back. */
export const undone = async (sandbox: CopySandbox, job: CopyJob): Promise<CopyJob> => {
    await sandbox.engine().undo(
        job.id,
        job.items.map(({ id }) => id),
    );
    return await jobWhen(sandbox, job.id, (now) => ended(now) && now.items.every(({ phase }) => phase === "undone" || phase === "failed"));
};
