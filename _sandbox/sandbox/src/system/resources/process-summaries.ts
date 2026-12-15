import type { ProcessRole } from "@intentic/sandbox-contract/schemas/metrics";
import { opt } from "../../opt.js";
import { CONVERSATION_DETACHED_KINDS, DAEMON_OWNER, type DetachedKind, ONE_SHOT_OWNER } from "../../seams/workload-stamp.js";

// The minute's per-process summaries (resource-metrics.ts): the heaviest processes, and the memory each owner held.

// What a summary reads of one of the sampler's rows (resource-metrics.ts ProcessRow).
interface SummaryRow {
    readonly pid: number;
    readonly name: string;
    readonly program: string | undefined;
    readonly role: ProcessRole;
    readonly rssBytes: number;
    readonly swapBytes: number;
    readonly threads: number;
    readonly owner?: string | undefined;
    readonly jobId?: string | undefined;
}

// One row per heavy process, so a peak can be attributed after the fact; the roles above only say which bucket it was in,
// the owner and job whose work it was (2026-11-05: a 17.6 GB game client sat in this list as `other`, tied to nothing).
export interface TopProcess {
    readonly pid: number;
    readonly name: string;
    readonly program: string | undefined;
    readonly role: ProcessRole;
    readonly rssBytes: number;
    readonly swapBytes: number;
    readonly threads: number;
    readonly owner?: string;
    readonly jobId?: string;
}

const TOP_PROCESSES = 8;

// Heaviest first by resident plus swapped, since a paged-out process is still the one holding the memory.
export const topProcesses = (rows: readonly SummaryRow[], limit: number = TOP_PROCESSES): TopProcess[] =>
    rows
        .toSorted((left, right) => right.rssBytes + right.swapBytes - (left.rssBytes + left.swapBytes))
        .slice(0, limit)
        .map(({ pid, name, program, role, rssBytes, swapBytes, threads, owner, jobId }) => ({
            pid,
            name,
            program,
            role,
            rssBytes,
            swapBytes,
            threads,
            ...opt("owner", owner),
            ...opt("jobId", jobId),
        }));

// The key unstamped processes are summed under: no conversation id is one word, and neither reserved owner is this one.
const UNSTAMPED = "unstamped";

export interface OwnerSummary {
    readonly count: number;
    readonly rssBytes: number;
    readonly swapBytes: number;
}

/** Resident and swapped bytes by owner stamp, so a minute's line says whose work held the memory, not only what kind. */
export const ownerSums = (rows: readonly Pick<SummaryRow, "owner" | "rssBytes" | "swapBytes">[]): Record<string, OwnerSummary> => {
    const sums = new Map<string, OwnerSummary>();
    for (const { owner = UNSTAMPED, rssBytes, swapBytes } of rows) {
        const sum = sums.get(owner) ?? { count: 0, rssBytes: 0, swapBytes: 0 };
        sums.set(owner, { count: sum.count + 1, rssBytes: sum.rssBytes + rssBytes, swapBytes: sum.swapBytes + swapBytes });
    }
    return Object.fromEntries(sums);
};

// WHOSE A PROCESS IS, ON /agents (2026-12-15). Every process lands in exactly one place, so the cards and the rest add up
// to the whole: a conversation's, by its owner stamp; the sandbox's own, shared by every conversation (stamped `daemon`
// or `one-shot`, or a detached child of the daemon's own kind: the extension host, an isolation anchor, a probe); or
// nobody's, which is the gap a spawner left and is said so (unstampedNews).
export type Attribution = { readonly kind: "conversation"; readonly id: string } | { readonly kind: "shared" } | { readonly kind: "unstamped" };

const RESERVED_OWNERS: ReadonlySet<string> = new Set([DAEMON_OWNER, ONE_SHOT_OWNER]);

export const attributionOf = (owner: string | undefined, detached: DetachedKind | undefined): Attribution => {
    if (owner !== undefined) {
        return RESERVED_OWNERS.has(owner) ? { kind: "shared" } : { kind: "conversation", id: owner };
    }
    return detached !== undefined && !CONVERSATION_DETACHED_KINDS.has(detached) ? { kind: "shared" } : { kind: "unstamped" };
};

// What the log names an unstamped process by: its program word, else the kernel's comm. Never its argv.
interface UnstampedRow {
    readonly name: string;
    readonly program?: string | undefined;
    readonly owner?: string | undefined;
    readonly detached?: DetachedKind | undefined;
    readonly rssBytes: number;
    readonly swapBytes: number;
}

export interface UnstampedSighting {
    readonly program: string;
    readonly processes: number;
    // Resident plus swapped, as the top list counts it.
    readonly heldBytes: number;
}

/** The programs among `rows` no stamp names that `said` has not named yet, heaviest first; each is added to `said`, so a
 *  daemon run logs each program once and the gap a spawner leaves is in the log, not only on the board. */
export const unstampedNews = (rows: readonly UnstampedRow[], said: Set<string>): UnstampedSighting[] => {
    const found = new Map<string, UnstampedSighting>();
    for (const row of rows) {
        const program = row.program ?? row.name;
        if (said.has(program) || attributionOf(row.owner, row.detached).kind !== "unstamped") {
            continue;
        }
        const seen = found.get(program) ?? { program, processes: 0, heldBytes: 0 };
        found.set(program, { program, processes: seen.processes + 1, heldBytes: seen.heldBytes + row.rssBytes + row.swapBytes });
    }
    for (const program of found.keys()) {
        said.add(program);
    }
    return [...found.values()].toSorted((left, right) => right.heldBytes - left.heldBytes);
};
