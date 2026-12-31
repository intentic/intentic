import { type FSWatcher, watch } from "node:fs";
import { errorMessage } from "@intentic/base/errors";
import type { Logger } from "pino";
import { cgroupNumber, flatKeyed, type ReadText, readText } from "../cgroup.js";
import { onCgroupPass, workloadLeafOf } from "../daemon-cgroup.js";
import { countedAs, type ScannedProcess, scanProcesses } from "../process-scan.js";

/* WHO MET THE LIMIT ON PROCESSES (2026-12-31). The kernel refuses to start one more and tells only the program that asked,
   which makes of it whatever it does: a build that dies on EAGAIN, a shell that prints nothing. The cgroup counts each
   refusal in `pids.events` and notifies the change, so the moment one happens this looks at which limit it was
   (process-limits.ts), counts what runs, and hands over the command that holds the most of it for whoever should be told
   (agent/tools/notices/process-limit.ts). Nothing is ended for it: a build that started too many workers finishes with the
   ones it got, and a fork loop is stopped by the one who can tell it is one.

   Where a refusal is counted depends on the kernel: before 6.11 in the cgroup of the process that asked, since then in the
   one whose limit it met. So all of them are watched, and what is full decides. A container inside the sandbox has a
   cgroup of its own under the engine's, which an older kernel counts in and nobody watches, so each minute's pass over the
   cgroups (daemon-cgroup.ts) looks as well. */

export type LimitedPart = "agents" | "workload" | "engine";

export interface LimitMeeting {
    readonly part: LimitedPart;
    readonly running: number;
    readonly allowed: number;
    /** The command that runs the most of them, where the scan could tell; never for the engine's containers. */
    readonly holder: LimitHolder | undefined;
}

export interface LimitHolder {
    /** The conversation it was started by, as its stamp names it. */
    readonly owner: string | undefined;
    /** All that conversation (or whoever has no stamp) runs, and this one command of it. */
    readonly ofOwner: number;
    readonly ofCommand: number;
    readonly jobId: string | undefined;
    /** The capture dir of the agent's call it is part of, which holds the command as the agent wrote it (bin/tmux-run). */
    readonly runDir: string | undefined;
    /** The command line most of its processes have. */
    readonly argv: string | undefined;
}

const PARTS: Readonly<Record<LimitedPart, string>> = { agents: "workload/agents", workload: "workload", engine: "docker" };
// Whose processes count towards each, a cgroup's own list naming only what is in it directly.
const COUNTED: Readonly<Record<Exclude<LimitedPart, "engine">, readonly string[]>> = {
    agents: ["workload/agents"],
    workload: ["workload", "workload/own", "workload/agents"],
};
const COUNTERS = ["workload/agents", "workload/own", "workload", "docker"] as const;

// A refusal is over by the time it is looked at, and what met the limit may have shrunk since: this near it still says which.
const NEAR = 0.9;
// Let the burst that announced itself be one look.
const SETTLE_MS = 300;
// Counting thousands of processes costs the daemon too, so at most this often.
const LOOK_EVERY_MS = 60_000;
// Told again only when it is still so this much later.
const TOLD_FOR_MS = 10 * 60_000;

const most = <T>(items: Iterable<T>, size: (item: T) => number): T | undefined => {
    let best: T | undefined;
    for (const item of items) {
        best = best === undefined || size(item) > size(best) ? item : best;
    }
    return best;
};

const threadsOf = (processes: readonly ScannedProcess[]): number => processes.reduce((sum, { threads }) => sum + (threads ?? 1), 0);

/** The command that runs the most of `processes`, counted in threads as the limit counts them. Pure. */
export const largestHolder = (processes: readonly ScannedProcess[]): LimitHolder | undefined => {
    const theirs = most(Map.groupBy(processes, (process) => countedAs(process).owner).values(), threadsOf);
    if (theirs === undefined) {
        return undefined;
    }
    const first = theirs[0];
    const command = most(Map.groupBy(theirs, ({ runDir }) => runDir).values(), threadsOf) ?? theirs;
    const line = most(
        Map.groupBy(command, ({ argv }) => argv),
        ([, same]) => threadsOf(same),
    );
    return {
        owner: first === undefined ? undefined : countedAs(first).owner,
        ofOwner: threadsOf(theirs),
        ofCommand: threadsOf(command),
        jobId: command.find(({ jobId }) => jobId !== undefined)?.jobId,
        runDir: command[0]?.runDir,
        argv: line?.[0],
    };
};

export interface LimitWatchDeps {
    readonly tell: (meeting: LimitMeeting) => Promise<void>;
    readonly logger: Pick<Logger, "warn">;
    // The container's cgroup root, read off the daemon's own by default; and what reads, counts, waits and watches: tests give theirs.
    readonly root?: string;
    readonly read?: ReadText;
    readonly scan?: () => Promise<readonly ScannedProcess[]>;
    readonly now?: () => number;
    readonly settleMs?: number;
    readonly watchFile?: (path: string, changed: () => void) => () => void;
}

export interface LimitWatch {
    /** Looks now, unless it looked within the last minute at a limit that was met. */
    readonly look: () => Promise<void>;
    readonly stop: () => void;
}

const watchCounter = (path: string, changed: () => void): (() => void) => {
    let watcher: FSWatcher | undefined;
    try {
        watcher = watch(path, { persistent: false }, changed);
        // a watch that breaks later leaves the minute's look, which finds the same thing a little later.
        watcher.on("error", () => undefined);
    } catch {
        // no such cgroup, or no watch to be had: the minute's look is what is left.
        return () => undefined;
    }
    return () => watcher?.close();
};

export const startLimitWatch = (deps: LimitWatchDeps): LimitWatch => {
    const read = deps.read ?? readText;
    const now = deps.now ?? Date.now;
    const counted = new Map<string, number>();
    const told = new Map<string, number>();
    const stops: (() => void)[] = [];
    let root = deps.root;
    let lastScanAt = Number.NEGATIVE_INFINITY;
    let settling: NodeJS.Timeout | undefined;
    let looking: Promise<void> = Promise.resolve();
    let stopped = false;

    // Which counters moved since the last look; the first only sets where counting starts.
    const moved = async (at: string): Promise<ReadonlySet<string>> => {
        const found = new Set<string>();
        for (const counter of COUNTERS) {
            const hits = flatKeyed(await read(`${at}/${counter}/pids.events`))["max"];
            const before = counted.get(counter);
            if (hits !== undefined) {
                counted.set(counter, hits);
                if (before !== undefined && hits > before) {
                    found.add(counter);
                }
            }
        }
        return found;
    };

    const fullness = async (at: string): Promise<readonly { readonly part: LimitedPart; readonly running: number; readonly allowed: number }[]> =>
        (
            await Promise.all(
                (Object.keys(PARTS) as LimitedPart[]).map(async (part) => {
                    const [running, allowed] = (
                        await Promise.all([read(`${at}/${PARTS[part]}/pids.current`), read(`${at}/${PARTS[part]}/pids.max`)])
                    ).map(cgroupNumber);
                    return running === undefined || allowed === undefined ? [] : [{ part, running, allowed }];
                }),
            )
        ).flat();

    // The processes the limit counts: the daemon, the engine and what they run have no stamp either, and would be added to
    // whatever of an agent's lost its own.
    const holderOf = async (at: string, part: Exclude<LimitedPart, "engine">): Promise<LimitHolder | undefined> => {
        const [scanned, ...lists] = await Promise.all([
            (deps.scan ?? scanProcesses)(),
            ...COUNTED[part].map((cgroup) => read(`${at}/${cgroup}/cgroup.procs`)),
        ]);
        const inside = new Set(lists.flatMap((list) => (list ?? "").split("\n").filter(Boolean).map(Number)));
        return largestHolder(inside.size === 0 ? scanned : scanned.filter(({ pid }) => inside.has(pid)));
    };

    const pass = async (at: string): Promise<void> => {
        const refused = await moved(at);
        const parts = await fullness(at);
        const met =
            refused.size === 0
                ? parts.find(({ running, allowed }) => running >= allowed)
                : (parts.find(({ running, allowed }) => running >= allowed * NEAR) ??
                  parts.find(({ part }) => refused.has(PARTS[part])) ??
                  parts.find(({ part }) => part === "workload"));
        if (met === undefined || now() - lastScanAt < LOOK_EVERY_MS) {
            return;
        }
        lastScanAt = now();
        const holder = met.part === "engine" ? undefined : await holderOf(at, met.part);
        const key = `${met.part}:${holder?.owner ?? ""}`;
        if (now() - (told.get(key) ?? Number.NEGATIVE_INFINITY) < TOLD_FOR_MS) {
            return;
        }
        told.set(key, now());
        await deps.tell({ ...met, holder });
    };

    const look = (): Promise<void> => {
        const at = root;
        if (at === undefined || stopped) {
            return Promise.resolve();
        }
        looking = looking
            .then(() => pass(at))
            .catch((error: unknown) =>
                deps.logger.warn({ reason: errorMessage(error) }, "process limit: a refusal to start a process could not be looked into"),
            );
        return looking;
    };

    const changed = (): void => {
        settling ??= setTimeout(() => {
            settling = undefined;
            void look();
        }, deps.settleMs ?? SETTLE_MS).unref();
    };

    const begin = async (): Promise<void> => {
        root ??= workloadLeafOf((await read("/proc/self/cgroup")) ?? "")?.replace(/\/workload$/u, "");
        if (root === undefined || stopped) {
            return;
        }
        for (const counter of COUNTERS) {
            stops.push((deps.watchFile ?? watchCounter)(`${root}/${counter}/pids.events`, changed));
        }
        stops.push(onCgroupPass(() => void look()));
        await look();
    };
    void begin();

    return {
        look,
        stop: () => {
            stopped = true;
            clearTimeout(settling);
            for (const stop of stops.splice(0)) {
                stop();
            }
        },
    };
};
