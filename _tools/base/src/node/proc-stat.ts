import { readFileSync } from "node:fs";

/* Linux procfs's process identity and the fields this daemon reads from it, parsed once. */

export interface ParsedProcStat {
    // The kernel's comm: the executable's basename, at most 15 characters, and free to contain spaces and parentheses.
    readonly comm: string;
    // It has exited and its parent has not collected it (state Z): it holds a pid and nothing else.
    readonly zombie?: true;
    readonly ppid: number;
    readonly pgrp: number;
    // The session it belongs to: a tmux pane's root process leads one, and whatever it starts keeps it, reparented or not.
    readonly session?: number;
    // Its terminal's foreground process group (tpgid): only a process in it reads the terminal without being stopped.
    // -1 when it has no controlling terminal.
    readonly foreground?: number;
    // User plus system time, in clock ticks.
    readonly cpuTicks?: number;
    // The same for children already waited for: what a reaped command leaves in the parent that collected it.
    readonly childCpuTicks?: number;
    // How many threads it runs, which is what a limit on processes counts it as.
    readonly threads?: number;
    readonly startTimeTicks?: number;
    // Resident set, in pages.
    readonly rssPages?: number;
}

type MutableProcStat = { -readonly [K in keyof ParsedProcStat]: ParsedProcStat[K] };

const nonnegativeInteger = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;

const sumOf = (left: number, right: number): number | undefined => ([left, right].every(nonnegativeInteger) ? left + right : undefined);

export const procFields = (stat: string) => {
    // comm is bracketed by the FIRST "(" and the LAST ")", since a comm may itself hold either.
    const open = stat.indexOf("(");
    const close = stat.lastIndexOf(")");
    if (open < 0 || close < open) {
        return undefined;
    }
    const fields = stat
        .slice(close + 1)
        .trim()
        .split(/\s+/u);
    return { comm: stat.slice(open + 1, close), fields };
};

export const parseProcStat = (stat: string): ParsedProcStat | undefined => {
    const row = procFields(stat);
    if (!row) {
        return undefined;
    }
    const { comm, fields } = row;
    const ppid = Number(fields[1]);
    const pgrp = Number(fields[2]);
    const session = Number(fields[3]);
    const foreground = Number(fields[5]);
    const cpuTicks = sumOf(Number(fields[11]), Number(fields[12]));
    const childCpuTicks = sumOf(Number(fields[13]), Number(fields[14]));
    const threads = Number(fields[17]);
    const startTimeTicks = Number(fields[19]);
    const rssPages = Number(fields[21]);
    if (![ppid, pgrp].every(nonnegativeInteger)) {
        return undefined;
    }
    const parsed: MutableProcStat = { comm, ppid, pgrp };
    if (fields[0] === "Z") {
        parsed.zombie = true;
    }
    if (nonnegativeInteger(session)) {
        parsed.session = session;
    }
    if (Number.isSafeInteger(foreground)) {
        parsed.foreground = foreground;
    }
    if (cpuTicks !== undefined) {
        parsed.cpuTicks = cpuTicks;
    }
    if (childCpuTicks !== undefined) {
        parsed.childCpuTicks = childCpuTicks;
    }
    if (nonnegativeInteger(threads)) {
        parsed.threads = threads;
    }
    if (nonnegativeInteger(startTimeTicks)) {
        parsed.startTimeTicks = startTimeTicks;
    }
    if (nonnegativeInteger(rssPages)) {
        parsed.rssPages = rssPages;
    }
    return parsed;
};

export interface ProcessIdentity {
    readonly pid: number;
    readonly startTimeTicks: number;
}

export const processIdentity = (pid: number = process.pid): ProcessIdentity | undefined => {
    try {
        const stat = parseProcStat(readFileSync(`/proc/${pid}/stat`, "utf8"));
        return stat?.startTimeTicks === undefined || stat.zombie ? undefined : { pid, startTimeTicks: stat.startTimeTicks };
    } catch {
        return undefined;
    }
};

/** A process as a file names it that outlives the machine's run: one pid and start come round again in the next. */
export interface LastingIdentity extends ProcessIdentity {
    // The run of the machine it belongs to. None where the kernel names none.
    readonly bootId?: string;
}

const bootId = (): string | undefined => {
    try {
        return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || undefined;
    } catch {
        return undefined;
    }
};

export const lastingIdentity = (pid: number = process.pid): LastingIdentity | undefined => {
    const identity = processIdentity(pid);
    const boot = bootId();
    return identity === undefined || boot === undefined ? identity : { ...identity, bootId: boot };
};

/** Whether that process still runs. Start times count from the machine's start, and a container starts the same programs in the
 * same order each time, so after a reboot another process can have both the pid and the start. */
export const sameProcess = (identity: LastingIdentity): boolean => {
    if (identity.bootId !== undefined && identity.bootId !== bootId()) {
        return false;
    }
    const current = processIdentity(identity.pid);
    return current !== undefined && current.startTimeTicks === identity.startTimeTicks;
};
