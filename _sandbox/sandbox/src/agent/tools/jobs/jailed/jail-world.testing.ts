import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, readlinkSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { HISTORY_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import { makeOwnedDir } from "@intentic/testing/owned-dir";
import { requires } from "@intentic/testing/requires";
import type { Logger } from "pino";
import { createTurnIsolation, type IsolationAnchor, startAnchor, type TurnIsolation } from "../../../../conversations/worktrees/isolation.js";
import { jailPlanOf, sandboxEnv } from "../../../../conversations/worktrees/turn-sandbox.js";
import { workloadStamp } from "../../../../seams/workload-stamp.js";
import { type ScannedProcess, scanProcesses } from "../../../../system/resources/process-scan.js";
import { namespaceTargetOf, nsenterArgv } from "../../../../workload/namespace-entry.js";
import { type BackgroundJob, jobFinished } from "../background-jobs.js";
import { writeRunFiles } from "../run-files.js";

// A real jail around a small workspace, and an agent's background commands in it as the Bash hook runs them: through
// bin/tmux-run, on the jail's own tmux server. Shared by the tests of what lives and what ends in one.

export const jailRuns = requires(
    existsSync(HISTORY_ROOT) &&
        spawnSync("bwrap", ["--unshare-user", "--unshare-pid", "--disable-userns", "--cap-drop", "ALL", "--ro-bind", "/", "/", "true"], { timeout: 10_000 })
            .status === 0,
    `bubblewrap with user namespaces, and the history volume at ${HISTORY_ROOT}`,
    { lane: "machine" },
);

const TMUX_RUN = join(import.meta.dirname, "../../../../../bin/tmux-run");

export interface JailWorld {
    readonly root: string;
    readonly history: string;
    readonly gits: string;
    readonly isolation: TurnIsolation;
    // A jail of a main-tree conversation's turn, as the turn's placement starts one.
    readonly jail: () => Promise<IsolationAnchor>;
    // Runs `job`'s command in that jail, stamped as the conversation's, and answers once its pane runs it.
    readonly run: (anchor: IsolationAnchor, job: BackgroundJob) => Promise<void>;
    readonly inside: (anchor: IsolationAnchor, script: string, env?: Readonly<Record<string, string>>) => { readonly code: number | null; readonly out: string };
    // This machine's processes as a sweep reads them, held to the ones in this world's jails and the ones holding those open:
    // a sweep in a test acts on what it finds, and everything else here is somebody's.
    readonly scan: () => Promise<ScannedProcess[]>;
    // How many processes in its jails run exactly this command line.
    readonly running: (argv: string) => Promise<number>;
    // Ends every jail this world started, and takes its files.
    readonly dispose: () => Promise<void>;
}

const pidNamespaceOf = (pid: number | "self"): string | undefined => {
    try {
        return readlinkSync(`/proc/${String(pid)}/ns/pid`);
    } catch {
        // gone since it was listed.
        return undefined;
    }
};

const commandLineOf = (pid: number): string | undefined => {
    try {
        return readFileSync(`/proc/${String(pid)}/cmdline`, "utf8").replaceAll("\0", " ").trim();
    } catch {
        // gone since it was listed.
        return undefined;
    }
};

export const alive = (pid: number): boolean => {
    try {
        const stat = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
        // The state follows the command, whose brackets may hold any character; a zombie has ended.
        return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
    } catch {
        return false;
    }
};

export const until = async (condition: () => boolean | Promise<boolean>, ms: number): Promise<boolean> => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
        if (await condition()) {
            return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return condition();
};

export const jailWorld = async (): Promise<JailWorld> => {
    const base = makeOwnedDir(HISTORY_ROOT, ".jailed-jobs-");
    const root = join(base, "work");
    const history = join(base, "history");
    const gits = join(base, "gits");
    await mkdir(root, { recursive: true });
    await mkdir(history, { recursive: true });
    copyFileSync(TMUX_RUN, join(root, "tmux-run"));
    const isolation = createTurnIsolation({ root, historyRoot: history, logger: unstubbed<Logger>("logger", { warn: () => {} }) });
    const anchors: IsolationAnchor[] = [];
    const envOf = (anchor: IsolationAnchor, job: Pick<BackgroundJob, "conversationId"> | undefined, extra: Readonly<Record<string, string>>): NodeJS.ProcessEnv => {
        const { TMUX: _tmux, TMUX_PANE: _pane, ...env } = process.env;
        return { ...env, ...(anchor.sandbox === undefined ? {} : sandboxEnv(anchor.sandbox)), ...(job === undefined ? {} : workloadStamp(job.conversationId)), ...extra };
    };
    const scan = async (): Promise<ScannedProcess[]> => {
        const own = pidNamespaceOf("self");
        const namespaces = new Set(anchors.flatMap((anchor) => pidNamespaceOf(anchor.pid) ?? []).filter((namespace) => namespace !== own));
        const jailed = (pid: number): boolean => namespaces.has(pidNamespaceOf(pid) ?? "");
        const scanned = await scanProcesses();
        const groups = new Set(scanned.filter(({ pid }) => jailed(pid) && anchors.some((anchor) => anchor.pid === pid)).map(({ pgrp }) => pgrp));
        return scanned.filter(({ pid, pgrp }) => groups.has(pgrp) || jailed(pid));
    };
    return {
        root,
        history,
        gits,
        isolation,
        jail: async () => {
            const sessions = join(history, "conversations", String(anchors.length), "jail-sessions");
            await mkdir(sessions, { recursive: true });
            const anchor = await startAnchor(jailPlanOf(await isolation.planFor(root, undefined), sessions, { gits }));
            anchors.push(anchor);
            return anchor;
        },
        run: async (anchor, job) => {
            await writeRunFiles(job.dir, [
                { name: "line", content: `${job.command}\n` },
                { name: "said", content: job.command },
                { name: "name", content: "job" },
            ]);
            const entry = nsenterArgv(namespaceTargetOf(anchor), root, "bash", [join(root, "tmux-run"), "-b", job.dir, "-f", join(job.dir, "line"), job.session]);
            // The wrapper alone, as the turn's CLI holds it: the pane it opens is the jail's tmux server's.
            const wrapper = spawn(entry.command, entry.args, { env: envOf(anchor, job, {}), stdio: "ignore" });
            const started = await until(() => existsSync(join(job.dir, "pid")) || jobFinished(job), 20_000);
            wrapper.kill("SIGTERM");
            if (!started) {
                throw new Error("the job's pane never started in the jail");
            }
        },
        inside: (anchor, script, env = {}) => {
            const entry = nsenterArgv(namespaceTargetOf(anchor), root, "bash", ["-c", script]);
            const ran = spawnSync(entry.command, entry.args, { env: envOf(anchor, undefined, env), encoding: "utf8", timeout: 20_000 });
            return { code: ran.status, out: `${ran.stdout}${ran.stderr}`.trim() };
        },
        scan,
        running: async (argv) => (await scan()).filter(({ pid }) => commandLineOf(pid) === argv).length,
        dispose: async () => {
            for (const anchor of anchors) {
                anchor.dispose();
                try {
                    process.kill(anchor.pid, "SIGKILL");
                } catch {
                    // ended by the test, or by itself.
                }
            }
            await until(() => anchors.every((anchor) => !alive(anchor.pid)), 5_000);
            await rm(dirname(root), { recursive: true, force: true, maxRetries: 3 });
        },
    };
};

// A file somewhere outside every jail, for the tests of what a jail must not be able to turn the daemon's reads into.
export const hiddenFile = async (world: JailWorld, content: string): Promise<string> => {
    const path = join(world.history, "hidden");
    await writeFile(path, content);
    return path;
};
