import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { workspacePaths } from "../../workspace/workspace.js";
import { commit, sh, silentLogger, tempDir, write } from "../git.testing.js";
import { arrivalLanding, followProjectArrival } from "./project-arrival.js";
import { ensureProjectRepo, initialSubject } from "./project-repo.js";
import { ensureRootRepo } from "./root-repo.js";

const NAME = "my-app";

// A fresh project sandbox, its folder's repo born before file sync has delivered anything, and its arrival followed.
const followed = async () => {
    const base = await tempDir();
    const [root, historyRoot] = [join(base, "work"), join(base, "history")];
    await mkdir(root);
    await ensureRootRepo(workspacePaths(root), historyRoot);
    await ensureProjectRepo(workspacePaths(root), historyRoot, NAME);
    const project = join(root, NAME);
    const listeners = new Set<(paths: string[]) => void>();
    let landings = 0;
    const stop = followProjectArrival({
        workspaceRoot: root,
        name: NAME,
        withRepoLock: (_repo, task) => task(),
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        logger: silentLogger,
        landed: () => void (landings += 1),
        quietMs: 50,
    });
    return {
        project,
        listeners,
        stop,
        announce: (...paths: string[]) => listeners.forEach((listener) => listener(paths)),
        landed: (times: number) => waitFor(() => expect(landings).toBe(times), SETTLES),
        status: () => sh(project, "status", "--porcelain"),
    };
};

test("what the first copy delivers is committed under the arrival subject once the folder goes quiet, until someone else commits", async () => {
    const h = await followed();
    // The start's own quiet finds nothing to commit.
    await h.landed(1);
    await write(h.project, { "package.json": "{}\n", "src/index.ts": "export {};\n" });
    // Another folder's batch moves nothing.
    h.announce("elsewhere/file.txt");
    expect(arrivalLanding(NAME)).toBe(false);
    h.announce(`${NAME}/package.json`, `${NAME}/src/index.ts`);
    // Mid-copy: the review leaves the folder out until the quiet commit has filed it.
    expect(arrivalLanding(NAME)).toBe(true);
    await h.landed(2);
    expect(arrivalLanding(NAME)).toBe(false);
    expect(await h.status()).toBe("");
    expect(await sh(h.project, "log", "--format=%s")).toBe(`${initialSubject(NAME)}\n${initialSubject(NAME)}`);

    // A turn's or a land's commit ends the arrival: what changes after it is the owner's to see.
    await commit(h.project, { "turn.txt": "a turn\n" });
    await write(h.project, { "later.txt": "an edit\n" });
    h.announce(`${NAME}/later.txt`);
    await h.landed(3);
    expect(await h.status()).toBe("?? later.txt");
    expect(h.listeners.size).toBe(0);
    h.stop();
});

test("past the window, a quiet folder is no longer read as arriving", async () => {
    const h = await followed();
    await h.landed(1);
    // The first commit's own date is what the window is counted from.
    const old = Bun.spawnSync(["git", "-C", h.project, "commit", "-q", "--amend", "--no-edit", "--allow-empty"], {
        env: { ...process.env, GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_COMMITTER_DATE: new Date(Date.now() - 61 * 60_000).toISOString() },
    });
    expect(old.exitCode).toBe(0);
    await write(h.project, { "package.json": "{}\n" });
    h.announce(`${NAME}/package.json`);
    await h.landed(2);
    expect([await h.status(), h.listeners.size]).toEqual(["?? package.json", 0]);
    h.stop();
});
