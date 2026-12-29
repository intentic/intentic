// WHAT A BROWSER'S PROCESSES ARE and what they hold, as the kernel has it.
import { readdirSync, readFileSync } from "node:fs";

/** What `read` says, or nothing for a process that ended meanwhile. */
const ifThere = <T>(read: () => T): T | undefined => {
    try {
        return read();
    } catch (error) {
        if (["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) {
            return undefined;
        }
        throw error;
    }
};

/** What the kernel says of a process, from its state on. Its name comes before that, in brackets, and may have any character in it. */
const statOf = (process: number | string): readonly string[] => {
    const stat = ifThere(() => readFileSync(`/proc/${process}/stat`, "utf8"));
    return stat?.slice(stat.lastIndexOf(")") + 2).split(" ") ?? [];
};

/** Whether it runs: one that ended stays in the list until whoever started it has asked how. */
export const isRunning = (process: number): boolean => ![undefined, "Z"].includes(statOf(process)[0]);

/** `first` and all that it and those it started have started, as long as they run. */
export const family = (first: number): readonly number[] => {
    const children = new Map<number, number[]>();
    for (const name of readdirSync("/proc").filter((one) => /^\d+$/u.test(one))) {
        const [state, parent] = statOf(name);
        if (parent !== undefined && state !== "Z") {
            children.set(Number(parent), [...(children.get(Number(parent)) ?? []), Number(name)]);
        }
    }
    const all = [first];
    for (const one of all) {
        all.push(...(children.get(one) ?? []));
    }
    return all;
};

/** Whether the kernel says what every process holds: of a page's, which lets nobody look into it, only to root. */
export const isMemoryKnown = process.getuid?.() === 0;

/**
 * The megabytes `processes` hold together. What several of them share, the engine's own code most of all, is counted once
 * (each has its part of it, Pss), so the sum is what closing the browser would give back.
 */
export const megabytes = (processes: readonly number[]): number => {
    let kilobytes = 0;
    for (const one of processes) {
        const said = ifThere(() => readFileSync(`/proc/${one}/smaps_rollup`, "utf8"));
        kilobytes += Number(/^Pss:\s+(\d+) kB$/mu.exec(said ?? "")?.[1] ?? 0);
        kilobytes += Number(/^SwapPss:\s+(\d+) kB$/mu.exec(said ?? "")?.[1] ?? 0);
    }
    return kilobytes / 1024;
};
