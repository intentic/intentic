import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { undefinedIfMissing } from "@intentic/base/errors";
import { type RunnerMainLines, runnerGitUrl } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Logger } from "pino";
import { awaitsFolder, stopAwaitingFolder } from "../../workspace/layout/awaited-folders.js";
import { gitsRoot } from "../../workspace/layout/git-dir-owners.js";
import type { RunnerIdentity } from "../runner-identity.js";
import { bringTheRest, lacksBigFiles } from "./first-download.js";
import { fetchRepo } from "./mirror-fetch.js";
import { bringSubmodules } from "./mirror-submodules.js";
import type { RunnerSyncDeps } from "./mirror-git.js";

/* THE PARENT'S MAIN LINES, FETCHED BEFORE A TURN WAITS FOR THEM (2026-12-28). A runner heard where they were only as a turn
   was sent to it, so the turn paid for every commit since the last one, and the first turn ever for all of them: sixteen
   minutes. The parent now says so as this runner connects and each time a main line moves (../runner-follow.ts), and
   they are fetched here in the background.

   Fetched, not checked out: nothing under /work moves and no branch does, so a turn at work here sees none of it. The
   checkout is the next pull's, which finds its download done. */

// Two at a time: a turn's own pull may be on the link.
const FETCHED_AT_ONCE = 2;
// How long a failed try at the rest of a first download keeps the next one off: each starts by listing what is missing,
// seconds of one core over a long history.
const TRIED_AGAIN_AFTER_MS = 10 * 60 * 1000;

export interface MainLineFollower {
    /** Fetches every repo the parent named, after which it says so itself; the newest word replaces one not begun. */
    readonly follow: (lines: RunnerMainLines) => void;
    /** Runs a turn's own sync, which the rest of a first download makes way for and goes on after. */
    readonly besides: <T>(sync: () => Promise<T>) => Promise<T>;
}

export const createMainLineFollower = (
    deps: Pick<RunnerSyncDeps, "workspaceRoot" | "historyRoot" | "perf" | "worktrees">,
    identity: RunnerIdentity,
    logger: Pick<Logger, "info" | "warn">,
): MainLineFollower => {
    let wanted: RunnerMainLines | undefined;
    let due = false;
    let running = false;
    let notBefore = 0;
    // The turns' own syncs under way.
    const syncs = new Set<symbol>();
    const waiting = new Set<() => void>();

    // Every repo's git dir here, and the repo it is.
    const gitDirs = async (): Promise<{ readonly repo: string; readonly gitDir: string }[]> => {
        const gits = gitsRoot(deps.historyRoot);
        const entries = (await readdir(gits).catch(undefinedIfMissing)) ?? [];
        return entries.map((entry) => ({ repo: decodeURIComponent(entry), gitDir: join(gits, entry) }));
    };

    // One fetched for a folder that never came, of a repository the parent has no more, is left to the reaper.
    const letGoOfOthers = async (repos: RunnerMainLines["repos"]): Promise<void> => {
        const theirs = new Set(repos.map(({ repo }) => repo));
        for (const { repo, gitDir } of await gitDirs()) {
            if (!theirs.has(repo) && (await awaitsFolder(gitDir))) {
                await stopAwaitingFolder(gitDir);
            }
        }
    };

    const fetchWanted = async (): Promise<void> => {
        while (wanted !== undefined) {
            const { repos } = wanted;
            wanted = undefined;
            const from = Date.now();
            let fetched = 0;
            await mapPool(repos, FETCHED_AT_ONCE, async (repo) => {
                try {
                    const say = (line: string): void => logger.info({ line }, "runner sync, ahead of a turn");
                    const brought = await fetchRepo(deps, identity, repo, undefined, say);
                    fetched += brought.asked ? 1 : 0;
                    await bringSubmodules({ identity, repo, mirror: brought.mirror, say }, [brought.standing.parentMain]);
                } catch (error) {
                    // The next turn's own pull fetches it, and says so if it cannot.
                    logger.warn({ err: error, repo: repo.repo }, "runner sync: a main line could not be fetched ahead of a turn");
                }
            });
            await letGoOfOthers(repos);
            if (fetched > 0) {
                logger.info({ repos: repos.length, fetched, ms: Date.now() - from }, "runner sync: main lines fetched ahead of a turn");
            }
        }
    };

    // Before each part of the rest of a first download: a turn's own sync has the link, and a main line that moved goes first.
    const clear = async (): Promise<void> => {
        while (syncs.size > 0) {
            await new Promise<void>((resolve) => waiting.add(resolve));
        }
        await fetchWanted();
    };

    const fetchTheRest = async (): Promise<void> => {
        for (const { repo, gitDir } of await gitDirs()) {
            if (Date.now() < notBefore || !(await lacksBigFiles(gitDir))) {
                continue;
            }
            const from = Date.now();
            try {
                const files = await bringTheRest(identity, gitDir, runnerGitUrl(identity.parentUrl, repo), clear);
                logger.info({ repo, files, ms: Date.now() - from }, "runner sync: the old files a first download left out are in");
            } catch (error) {
                notBefore = Date.now() + TRIED_AGAIN_AFTER_MS;
                logger.warn({ err: error, repo }, "runner sync: old files a first download left out could not be fetched yet");
            }
        }
    };

    const run = async (): Promise<void> => {
        due = true;
        if (running) {
            return;
        }
        running = true;
        try {
            while (due) {
                due = false;
                await clear();
                await fetchTheRest();
            }
        } catch (error) {
            logger.warn({ err: error }, "runner sync: could not look at what is left to fetch");
        } finally {
            running = false;
        }
    };

    return {
        follow: (lines) => {
            wanted = lines;
            void run();
        },
        besides: async (sync) => {
            const mine = Symbol("sync");
            syncs.add(mine);
            try {
                return await sync();
            } finally {
                syncs.delete(mine);
                if (syncs.size === 0) {
                    for (const resume of waiting) {
                        resume();
                    }
                    waiting.clear();
                    void run();
                }
            }
        },
    };
};
