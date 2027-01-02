import { readFileSync } from "node:fs";

// What a process took of the machine so far, as Linux counts it.

const TICKS_A_SECOND = 100;

/** Processor time in milliseconds, its own and the kernel's for it. */
export const cpuMsOf = (pid: number): number => {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // Its name may hold anything, a space and a bracket too.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return ((Number(fields[11]) + Number(fields[12])) * 1_000) / TICKS_A_SECOND;
};

/** Memory that is its own, in bytes. */
export const memoryOf = (pid: number): number => Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"))?.[1] ?? 0) * 1_024;
