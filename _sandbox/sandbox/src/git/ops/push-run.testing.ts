import { execFile } from "node:child_process";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import type { TerminalRunner } from "../../terminal/terminal-run.js";
import { commit, sh, silentLogger, write } from "../git.testing.js";
import type { PushRunDeps } from "./push-run.js";

// What a push run is given in a suite: the real runner's contract (terminal-run.ts) without tmux, over real bash, and
// ears where the daemon notifies.

const exec = promisify(execFile);

// A session is a FIFO queue, `onStarted` fires as a command leaves it, and an abort rejects rather than answers a code.
const bashTerminal = (count: () => void): TerminalRunner => {
    const queues = new Map<string, Promise<unknown>>();
    const execute: TerminalRunner["tryRun"] = async (_session, command, { cwd, signal, onStarted }) => {
        signal?.throwIfAborted();
        count();
        onStarted?.();
        try {
            const { stdout, stderr } = await exec("bash", ["-c", command], { cwd, ...(signal === undefined ? {} : { signal }) });
            return { code: 0, output: stdout + stderr };
        } catch (cause) {
            // SAFETY: execFile rejects with its Error carrying the child's exit code and both streams.
            const failure = cause as { code?: number | string; stdout?: string; stderr?: string };
            if (signal?.aborted === true || typeof failure.code !== "number") {
                throw cause;
            }
            return { code: failure.code, output: (failure.stdout ?? "") + (failure.stderr ?? "") };
        }
    };
    return unstubbed<TerminalRunner>("terminalRun", {
        visible: true,
        tryRun: (session, command, options) => {
            const turn = (queues.get(session) ?? Promise.resolve()).then(() => execute(session, command, options));
            queues.set(session, turn.catch(() => undefined));
            return turn;
        },
    });
};

/**
 * A push run's services, with every away-notification sent (by title), every feed row (by type) and how many commands ran.
 * `hooksOff` is why no repository's hooks may run here, as the daemon answers it while a jailed turn could write them.
 */
export const pushServices = (hooksOff?: PushRun["hooksSkipped"]) => {
    const notified: string[] = [];
    const feed: string[] = [];
    let ran = 0;
    const services: PushRunDeps = {
        logger: silentLogger,
        terminalRun: bashTerminal(() => void (ran += 1)),
        pushSender: unstubbed<Services["pushSender"]>("pushSender", {
            notifyIfAway: async ({ title }) => {
                notified.push(title);
                return { delivered: 1, failed: 0 };
            },
        }),
        activity: unstubbed<Services["activity"]>("activity", { append: async ({ type }) => void feed.push(type) }),
        // Tells the rule runner a build on the reviewed tree from one outside it: every checkout here is outside.
        workspace: unstubbed<Services["workspace"]>("workspace", { root: WORKSPACE_ROOT }),
        repoHooksOff: async () => hooksOff,
    };
    return { services, notified, feed, ran: () => ran };
};

/** A real pre-push hook; what it prints goes to the pane, its exit code is git's answer. */
export const prePush = async (dir: string, script: string): Promise<void> => {
    await write(dir, { ".git/hooks/pre-push": `#!/bin/sh\n${script}\n` });
    await chmod(join(dir, ".git", "hooks", "pre-push"), 0o755);
};

/** A pre-push hook kept in the tree, committed there and named by core.hooksPath, as a turn that lands an edit to it leaves it. */
export const treePrePush = async (dir: string, script: string): Promise<void> => {
    await write(dir, { ".husky/pre-push": `#!/bin/sh\n${script}\n` });
    await chmod(join(dir, ".husky", "pre-push"), 0o755);
    await sh(dir, "config", "core.hooksPath", ".husky");
    await commit(dir, {}, "hooked");
};
