import { chmod } from "node:fs/promises";
import { join } from "node:path";
import type { RepoBackup } from "@intentic/sandbox-contract/schemas/git/backup";
import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { shellQuote } from "@intentic/sandbox-run/quote";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { Services } from "../../../composition.js";
import { commit, published, sh, silentLogger, write } from "../../git.testing.js";
import { createPushRuns } from "../../ops/push-run.js";
import { pushServices } from "../../ops/push-run.testing.js";
import { fetchTracked, followTracked } from "../follow-upstream.js";
import type { PullRequestAsk } from "./backup-review.js";
import { createBackup } from "./backup-status.js";

// The backup engine over real git and real push runs: a bare origin standing for the host, its clone as the main tree
// (the repository `root`), another writer's clone, and a stand-in for the host's API that records what it is asked.
// Quiet comes in a blink; the boot's look and the backoff never do.

const NEVER = 3_600_000;

type Choice = Partial<Pick<SandboxSettings, "mode" | "backupDestination">>;

export const backingUp = async (start: Choice = {}, hooksOff?: PushRun["hooksSkipped"]) => {
    const { origin, clone: main, theirs } = await published();
    let settings: Choice = { mode: "hands-off", ...start };
    let refsHeard: (repos: readonly string[]) => void = () => {};
    let settingsHeard: () => void = () => {};
    const told: string[] = [];
    const feed: string[] = [];
    const saved: (readonly string[])[] = [];
    const asked: PullRequestAsk[] = [];
    const pushes: string[] = [];
    const runs = createPushRuns(pushServices(hooksOff).services);
    runs.onSettled((run) => void pushes.push(`${run.command}: ${run.status}`));
    const choose = (next: Choice): void => {
        settings = { ...settings, ...next };
        settingsHeard();
    };
    const backup = createBackup({
        workspace: { root: main },
        mainDir: () => main,
        settings: async () => SandboxSettingsSchema.parse(settings),
        pushRuns: runs,
        activity: unstubbed<Services["activity"]>("activity", { append: async ({ content }) => void feed.push(content ?? "") }),
        logger: silentLogger,
        refs: (listener) => {
            refsHeard = listener;
            return () => {};
        },
        timing: { quietMs: 50, warmupMs: NEVER, backoffFloorMs: NEVER, backoffCapMs: NEVER },
    });
    backup.onProblem(({ problem }) => told.push(problem.kind));
    backup.start({
        save: async (repos) => {
            saved.push(repos);
            return [];
        },
        settingsChanges: (listener) => {
            settingsHeard = listener;
            return () => {};
        },
        // One pull request per ask, numbered as they come.
        pullRequests: async (ask) => {
            asked.push(ask);
            return { url: `https://host.test/pull/${asked.length}`, number: asked.length, branch: ask.branch, base: ask.base, opened: true };
        },
        setDestination: async (backupDestination) => choose({ backupDestination }),
    });
    const repo = async (): Promise<RepoBackup> => {
        const [entry] = (await backup.status()).repos;
        if (entry === undefined) {
            throw new Error("no repository in the status");
        }
        return entry;
    };
    /** Where the origin's branch is; empty when it has none. */
    const remote = (branch = "main"): Promise<string> => sh(origin, "for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`);
    /** A commit in the main tree, which the engine hears of. */
    const save = async (files: Record<string, string>, message = "mine"): Promise<string> => {
        const head = await commit(main, files, message);
        refsHeard(["root"]);
        return head;
    };
    return {
        backup,
        runs,
        main,
        origin,
        theirs,
        told,
        feed,
        saved,
        asked,
        pushes,
        choose,
        destination: () => settings.backupDestination,
        repo,
        remote,
        moved: () => refsHeard(["root"]),
        save,
        /** `save`, waited for until `branch` on the origin has it and the status says so. */
        sent: async (files: Record<string, string>, message: string, branch = "intentic/main"): Promise<string> => {
            const head = await save(files, message);
            await waitFor(async () => expect([await remote(branch), (await repo()).state]).toEqual([head, "backed-up"]), SETTLES);
            return head;
        },
        problem: (expected: object) => waitFor(async () => expect((await repo()).problem).toMatchObject(expected), SETTLES),
        settles: (expected: object) => waitFor(async () => expect(await repo()).toMatchObject(expected), SETTLES),
        /** One round of following the remote, as follow-origin.ts runs it, told to the engine. */
        follow: async (): Promise<string> => {
            await fetchTracked(main, "origin");
            const outcome = await followTracked(main, { branch: "main", upstream: "origin/main", remote: "origin" }, { author: { name: "t", email: "t@t" } });
            backup.followed([{ repo: "root", outcome }]);
            return outcome.status;
        },
    };
};

/** The host refusing every push to main the way GitHub words a protected branch. */
export const protectMain = async (origin: string): Promise<void> => {
    const refusal = "error: GH006: Protected branch update failed for refs/heads/main.\\nerror: Changes must be made through a pull request.\\n";
    await write(origin, { "hooks/pre-receive": `#!/bin/sh\nwhile read old new ref; do\n  if [ "$ref" = refs/heads/main ]; then printf ${shellQuote(refusal)} >&2; exit 1; fi\ndone\n` });
    await chmod(join(origin, "hooks", "pre-receive"), 0o755);
};
