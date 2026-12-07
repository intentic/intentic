import { join } from "node:path";
import { forkedExec } from "@intentic/base/git";
import { errnoCode } from "@intentic/base/errors";
import { pidsOf, procFile, type ProcStat, statOf } from "../../seams/session-processes.js";
import { isNoTmuxTarget } from "../tmux-server.js";

// FORCE QUIT (2026-12-07): what a tab offers once Ctrl+C has gone unheeded for a moment, a program still busy shutting
// down or ignoring SIGINT altogether. It SIGKILLs what the pane runs in front: the terminal's foreground process group,
// and whatever in the pane's kernel session descends from a member of it (a worker in a group of its own, which the
// group kill would miss). The pane's own first process, the shell, is spared, and so are its other jobs: the tab is
// left at its prompt.
//
// A pane whose first process runs without job control (an agent's or a job's runner, `bash <runner>`) keeps every child
// in its own group, so there the group IS the pane's first process's: that process is spared and its group's other
// members taken. At an interactive shell's prompt the shell's group holds nothing else, so nothing is killed.

export interface ProcRow extends ProcStat {
    readonly pid: number;
}

/**
 * The processes a force quit takes, from every process's stat row: the members of group `tpgid` in the session
 * `panePid` leads, and every member of that session descending from one, `panePid` itself never. Nothing for a terminal
 * with no foreground group (`tpgid` <= 0).
 */
export const frontProcesses = (rows: readonly ProcRow[], panePid: number, tpgid: number): ProcRow[] => {
    if (tpgid <= 0) {
        return [];
    }
    const members = rows.filter((row) => row.session === panePid && row.pid !== panePid);
    const taken = new Set(members.filter((row) => row.pgrp === tpgid).map((row) => row.pid));
    // A parent can be listed after its child, so the walk repeats until a pass adds nothing.
    let grew = taken.size > 0;
    while (grew) {
        grew = false;
        for (const row of members) {
            if (!taken.has(row.pid) && taken.has(row.ppid)) {
                taken.add(row.pid);
                grew = true;
            }
        }
    }
    return members.filter((row) => taken.has(row.pid));
};

/** What to call what was killed: the group's leader, else the pane's direct child among them, else any of them. */
export const frontCommand = (front: readonly ProcRow[], panePid: number, tpgid: number): string | undefined =>
    (front.find((row) => row.pid === tpgid) ?? front.find((row) => row.ppid === panePid) ?? front[0])?.comm;

const sessionRows = async (leader: number, procRoot: string): Promise<ProcRow[]> => {
    const rows: ProcRow[] = [];
    for (const pid of await pidsOf(procRoot)) {
        const stat = statOf(await procFile(join(procRoot, String(pid), "stat")));
        if (stat !== undefined && stat.session === leader) {
            rows.push({ pid, ...stat });
        }
    }
    return rows;
};

// The first process of the session's active pane, undefined when tmux holds no such session.
const activePanePid = async (session: string): Promise<number | undefined> => {
    const shown = await forkedExec("tmux", ["display-message", "-p", "-t", `=${session}:`, "#{pane_pid}"]).catch((cause: unknown) => {
        if (isNoTmuxTarget(cause)) {
            return undefined;
        }
        throw cause;
    });
    const pid = Number(shown?.stdout.trim());
    return shown !== undefined && Number.isInteger(pid) && pid > 0 ? pid : undefined;
};

const kill = (target: number): void => {
    try {
        process.kill(target, "SIGKILL");
    } catch (cause) {
        // Gone already, which is the point; any other refusal leaves running what the person was told is killed.
        if (errnoCode(cause) !== "ESRCH") {
            throw cause;
        }
    }
};

export type ForceQuit = { readonly killed: false } | { readonly killed: true; readonly command?: string };

/** Force quits what the session's active pane runs in front; undefined when tmux holds no such session. */
export const forceQuitSession = async (session: string, procRoot = "/proc"): Promise<ForceQuit | undefined> => {
    const panePid = await activePanePid(session);
    if (panePid === undefined) {
        return undefined;
    }
    // A pane whose process has exited (a finished command's window, kept by remain-on-exit) has no stat to read.
    const tpgid = statOf(await procFile(join(procRoot, String(panePid), "stat")))?.tpgid ?? 0;
    const front = frontProcesses(await sessionRows(panePid, procRoot), panePid, tpgid);
    if (front.length === 0) {
        return { killed: false };
    }
    // The group as one target too, so a member forked since the rows were read goes with it; never the pane's own group.
    if (tpgid !== panePid) {
        kill(-tpgid);
    }
    for (const row of front) {
        kill(row.pid);
    }
    const command = frontCommand(front, panePid, tpgid);
    return command === undefined ? { killed: true } : { killed: true, command };
};
