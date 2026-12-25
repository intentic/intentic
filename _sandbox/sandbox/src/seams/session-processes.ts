import { readdir, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { sleep } from "@intentic/base/async";
import { errnoCode, isMissing } from "@intentic/base/errors";

// The processes of one terminal session, found the way the kernel groups them rather than by parentage. tmux starts
// every pane with setsid, so the pane's first process leads a session everything the pane's command starts keeps:
// a turbo task and a `bun test` worker in process groups of their own, a dev server whose launcher exited and left it
// parented by init. A kill by process group or a closed terminal reaches none of those; a kill by session reaches all.

const NUMERIC = /^\d+$/u;
// How long a session's processes get to exit on SIGTERM before SIGKILL, and how often they are looked at meanwhile.
const TERM_GRACE_MS = 3_000;
const POLL_MS = 100;

export const pidsOf = async (procRoot: string): Promise<number[]> =>
    // allow(silent-catch): a proc root that can't be listed holds no processes to find, which is what an empty list says.
    (await readdir(procRoot).catch(() => [] as string[])).filter((entry) => NUMERIC.test(entry)).map(Number);

// One process's /proc file, empty once the process is gone: before the open that is a missing file, mid-read it is ESRCH.
export const procFile = (path: string): Promise<string> =>
    readFile(path, "utf8").catch((error: unknown) => {
        if (isMissing(error) || errnoCode(error) === "ESRCH") {
            return "";
        }
        throw error;
    });

// What one of a process's /proc links (`exe`, `cwd`) names; undefined once the process is gone, for a kernel thread, which
// has no program, and for a process this one may not look into (EACCES: another user's, without CAP_SYS_PTRACE).
export const procLink = (path: string): Promise<string | undefined> =>
    readlink(path).catch((error: unknown) => {
        if (isMissing(error) || errnoCode(error) === "ESRCH" || errnoCode(error) === "EACCES") {
            return undefined;
        }
        throw error;
    });

// The fields of a /proc/<pid>/stat line that place a process in its terminal: its name, its parent, its process group,
// its session, and its terminal's foreground process group (tpgid, the field after tty_nr; -1 with no terminal). The comm
// is bracketed by the first "(" and the LAST ")", since it may itself hold either. Read here rather than through
// system/resources/proc-stat.ts: this is a seam both the agent's jobs and the managed panels end sessions through, and a
// value import of platform from here would close a cycle the daemon-boundaries check refuses.
export interface ProcStat {
    readonly comm: string;
    readonly ppid: number;
    readonly pgrp: number;
    readonly session: number;
    readonly tpgid: number;
}

export const statOf = (stat: string): ProcStat | undefined => {
    const open = stat.indexOf("(");
    const close = stat.lastIndexOf(")");
    if (open < 0 || close < open) {
        return undefined;
    }
    const fields = stat
        .slice(close + 1)
        .trim()
        .split(/\s+/u);
    const [ppid, pgrp, session, tpgid] = [1, 2, 3, 5].map((index) => Number(fields[index]));
    if (ppid === undefined || pgrp === undefined || session === undefined || tpgid === undefined || ![ppid, pgrp, session, tpgid].every(Number.isInteger)) {
        return undefined;
    }
    return { comm: stat.slice(open + 1, close), ppid, pgrp, session, tpgid };
};

export const sessionOf = (stat: string): number | undefined => statOf(stat)?.session;
export const parentOf = (stat: string): number | undefined => statOf(stat)?.ppid;

/** Every process in the session `leader` leads, the leader itself excluded unless `withLeader`. */
const listMembers = async (leader: number, procRoot: string, withLeader: boolean): Promise<number[]> => {
    const members: number[] = [];
    for (const pid of await pidsOf(procRoot)) {
        if (pid === leader && !withLeader) {
            continue;
        }
        if (sessionOf(await procFile(join(procRoot, String(pid), "stat"))) === leader) {
            members.push(pid);
        }
    }
    return members;
};

// An empty look is believed only once a second one is empty too: a shell listed, then gone before its stat was read, may
// have started a process the listing was too early for (`(server &)`), which one look took for an ended session.
const sessionMembers = async (leader: number, procRoot: string, withLeader: boolean): Promise<number[]> => {
    const members = await listMembers(leader, procRoot, withLeader);
    return members.length > 0 ? members : listMembers(leader, procRoot, withLeader);
};

const signal = (pids: readonly number[], name: NodeJS.Signals): void => {
    for (const pid of pids) {
        try {
            process.kill(pid, name);
        } catch (error) {
            // Already gone is the point; any other refusal leaves running a process the caller believes ended.
            if (errnoCode(error) !== "ESRCH") {
                throw error;
            }
        }
    }
};

/**
 * Ends what a job pane runs, leaving the runner itself to see its command die and publish the status file as it does
 * for any exit. SIGTERM first; whatever is still there after the grace gets SIGKILL. Answers whether anything was
 * signalled at all.
 */
export const endSession = (leader: number, procRoot = "/proc", graceMs = TERM_GRACE_MS): Promise<boolean> => endMembers(leader, procRoot, graceMs, false);

/**
 * Ends everything left of a terminal session tmux has already closed, the pane's own first process included: what
 * killing a session leaves behind is whatever ignored the hangup (a `nohup`ed server, a worker in a group of its own,
 * a shell that traps HUP). The leader counts only while it still leads a session of its own number, so a pid reused
 * since by an ordinary process is never taken for it. Same SIGTERM, grace, SIGKILL as `endSession`.
 */
export const endWholeSession = (leader: number, procRoot = "/proc", graceMs = TERM_GRACE_MS): Promise<boolean> =>
    endMembers(leader, procRoot, graceMs, true);

const endMembers = async (leader: number, procRoot: string, graceMs: number, withLeader: boolean): Promise<boolean> => {
    const first = await sessionMembers(leader, procRoot, withLeader);
    if (first.length === 0) {
        return false;
    }
    signal(first, "SIGTERM");
    const deadline = Date.now() + graceMs;
    let left = first;
    // allow(product-polling): these are not the daemon's children, so no exit event reaches it; bounded to the grace
    while (left.length > 0 && Date.now() < deadline) {
        await sleep(POLL_MS, { unref: true });
        left = await sessionMembers(leader, procRoot, withLeader);
    }
    signal(left, "SIGKILL");
    if (left.length > 0) {
        // What one of them started between the last look and its end.
        signal(await sessionMembers(leader, procRoot, withLeader), "SIGKILL");
    }
    return true;
};
