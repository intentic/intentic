import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { sleep } from "@intentic/base/async";
import { errnoCode } from "@intentic/base/errors";
import { parseProcStat, processIdentity, type ProcessIdentity, sameProcess } from "@intentic/base/proc-stat";
import { z } from "zod";
import type { IsolationAnchor } from "../../../../conversations/worktrees/isolation.js";
import { sandboxLayout } from "../../../../conversations/worktrees/turn-sandbox.js";
import { parentOf, pidsOf, procFile, procLink } from "../../../../seams/session-processes.js";
import { jobRunnerPids } from "../job-processes.js";
import { type JailAccess, JailAccessSchema } from "./jail-access.js";

/* THE JAIL A BACKGROUND JOB RUNS IN, AS THE DAEMON KNOWS IT (2026-12-29): its dir, the process that is pid 1 in it and what
   the conversation could reach when it was made. Everything asked of a jail starts from that process, by its start time as
   well as its number, and a process counts as the jail's only by the pid namespace the kernel has it in, which nothing in
   a jail can leave, join or make: an argv naming a job's runner is any process's to wear. */
export const JobJailSchema = z.object({
    dir: z.string(),
    pid: z.number().int().positive(),
    startTimeTicks: z.number().int().nonnegative(),
    access: JailAccessSchema,
});
export type JobJail = z.infer<typeof JobJailSchema>;

/** The jail an anchored turn's jobs run in; undefined for a turn in none, or in one already gone. */
export const jobJailOf = (anchor: IsolationAnchor | undefined, access: JailAccess | undefined): JobJail | undefined => {
    const init = anchor?.sandbox === undefined || access === undefined ? undefined : processIdentity(anchor.pid);
    return anchor?.sandbox === undefined || access === undefined || init === undefined ? undefined : { dir: anchor.sandbox.dir, pid: init.pid, startTimeTicks: init.startTimeTicks, access };
};

const pidNamespaceOf = (pid: number | "self"): Promise<string | undefined> => procLink(join("/proc", String(pid), "ns", "pid"));

/** The pid namespace of a jail that still stands; undefined once it ended, or for one the kernel will not say. */
export const jailNamespace = async (jail: JobJail): Promise<string | undefined> => {
    if (!sameProcess(jail)) {
        return undefined;
    }
    const [namespace, own] = await Promise.all([pidNamespaceOf(jail.pid), pidNamespaceOf("self")]);
    return namespace === own ? undefined : namespace;
};

/** Which of these processes are in that pid namespace. */
export const membersOf = async (namespace: string, pids: readonly number[]): Promise<Set<number>> => {
    const found = await Promise.all(pids.map(async (pid) => ((await pidNamespaceOf(pid)) === namespace ? [pid] : [])));
    return new Set(found.flat());
};

/** The runner of each job dir still running in its own jail, by the dir; `known` is what an earlier look found. */
export const jailedRunners = async (jobs: readonly { readonly dir: string; readonly jail: JobJail }[], known?: ReadonlyMap<string, number>): Promise<Map<string, number>> => {
    const namespaces = new Map<string, string | undefined>();
    for (const { jail } of jobs) {
        if (!namespaces.has(jail.dir)) {
            namespaces.set(jail.dir, await jailNamespace(jail));
        }
    }
    const jailOf = new Map(jobs.map(({ dir, jail }) => [dir, namespaces.get(jail.dir)]));
    const standing = jobs.map(({ dir }) => dir).filter((dir) => jailOf.get(dir) !== undefined);
    return standing.length === 0 ? new Map() : jobRunnerPids(standing, "/proc", known, async (dir, pid) => (await pidNamespaceOf(pid)) === jailOf.get(dir));
};

/** The jail's own tmux server a runner's pane is on, by the pane it is the parent of; undefined where it has gone. */
export const jailTmuxOf = async (runner: number, jail: JobJail): Promise<number | undefined> => {
    const server = parentOf(await procFile(`/proc/${String(runner)}/stat`));
    if (server === undefined || server <= 1 || server === jail.pid) {
        return undefined;
    }
    const comm = parseProcStat(await procFile(`/proc/${String(server)}/stat`))?.comm;
    const namespace = await jailNamespace(jail);
    return comm?.startsWith("tmux") === true && namespace !== undefined && (await pidNamespaceOf(server)) === namespace ? server : undefined;
};

const groupOf = async (pid: number): Promise<number | undefined> => parseProcStat(await procFile(`/proc/${String(pid)}/stat`))?.pgrp;

// What runs in a jail beside the processes that hold it open, which are the anchor's own group (turn-sandbox.ts spawns it
// detached, and no process joins another session's group).
const guestsOf = async (jail: JobJail): Promise<ProcessIdentity[]> => {
    const namespace = await jailNamespace(jail);
    if (namespace === undefined) {
        return [];
    }
    const anchor = await groupOf(jail.pid);
    const guests: ProcessIdentity[] = [];
    for (const pid of await membersOf(namespace, await pidsOf("/proc"))) {
        const identity = processIdentity(pid);
        if (identity !== undefined && (await groupOf(pid)) !== anchor) {
            guests.push(identity);
        }
    }
    return guests;
};

const signalOne = (target: ProcessIdentity, signal: NodeJS.Signals): void => {
    if (!sameProcess(target)) {
        return;
    }
    try {
        process.kill(target.pid, signal);
    } catch (error) {
        // gone in between, which is the goal; any other refusal is a jail the caller would believe ended.
        if (errnoCode(error) !== "ESRCH") {
            throw error;
        }
    }
};

/** Lets go of a jail for a turn that is gone with its daemon: it then stands only while something in it runs (turn-sandbox.ts ANCHOR_SCRIPT). */
export const letGoOfJail = async (jail: JobJail): Promise<void> => {
    // already let go of is what this wants.
    await unlink(sandboxLayout(jail.dir).held).catch(() => undefined);
};

const TERM_GRACE_MS = 3_000;
const POLL_MS = 100;

/**
 * Ends a jail and everything in it: SIGTERM to what runs there, and after a grace its pid 1 killed, with which the kernel
 * ends whatever is left. Answers whether it still stood.
 */
export const endJail = async (jail: JobJail, graceMs = TERM_GRACE_MS): Promise<boolean> => {
    if ((await jailNamespace(jail)) === undefined) {
        return false;
    }
    for (const guest of await guestsOf(jail)) {
        signalOne(guest, "SIGTERM");
    }
    const deadline = Date.now() + graceMs;
    // allow(product-polling): these are not the daemon's children, so no exit event reaches it; bounded to the grace
    while (Date.now() < deadline && (await guestsOf(jail)).length > 0) {
        await sleep(POLL_MS, { unref: true });
    }
    signalOne(jail, "SIGKILL");
    return true;
};
