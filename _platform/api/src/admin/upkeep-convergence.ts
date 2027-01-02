import type { HostReport } from "@intentic/api-contract";
import { Prisma, type PrismaClient } from "@intentic/prisma";
import { compareVersions } from "@intentic/sandbox-contract/state/versions";
import type { SweptLine } from "./admin-digest.js";
import { DAY_MS } from "../durations.js";
import { hostReportsOf, reporterOf } from "../sandbox/host-report.js";

/* WHETHER A RELEASE BROUGHT OWNERS' MACHINES TO THE CURRENT SHAPE (2026-10-05). Each machine agent runs a standing
 * upkeep pass that clears what older releases left on its computer (retired installs, sync of deleted sandboxes, old
 * trash), and `ic sandbox fix` carries the last pass's counts on its host report (`upkeep`), with the agent's version.
 * This reads those reports across every sandbox, one per machine and environment, and sums them by agent version. A
 * machine on the newest agent that still holds leftovers its own pass could not clear is the one thing here a person
 * at intentic should look at: the release that was meant to clean it up did not. Older versions are only counted, since
 * their machines have not met the newest pass yet. */

// Reports older than this describe machines that may since have updated or gone; a report is posted every keeper pass.
const REPORT_WINDOW_MS = 7 * DAY_MS;

/* The kinds upkeep only reports and never clears (_devices/machine/src/upkeep: `second-ic.ts`, `other-account.ts`), each
 * counted under `skipped` on every pass. Their owner is told on This device; no release was meant to clear them. */
const REPORT_ONLY_KINDS: ReadonlySet<string> = new Set([`ic`, `agent`]);

// What a pass left that it was meant to clear: everything skipped, less what it only reports.
const uncleared = ({ skipped, kinds = {} }: NonNullable<HostReport[`upkeep`]>): number =>
    skipped - Object.entries(kinds).reduce((sum, [kind, count]) => sum + (REPORT_ONLY_KINDS.has(kind) ? count : 0), 0);

export interface ConvergenceRow {
    readonly version: string;
    readonly machines: number;
    // Machines whose last pass left something it was meant to clear (`uncleared` above zero).
    readonly holding: number;
    readonly found: number;
    readonly fixed: number;
    readonly kinds: Readonly<Record<string, number>>;
}

/** One row per agent version, newest first, from reports that carry an upkeep summary; each reporter counted once, by
 * its newest report, however many sandboxes it reports for. Pure. */
export const upkeepConvergence = (reports: readonly HostReport[]): ConvergenceRow[] => {
    const newest = new Map<string, { readonly at: number; readonly upkeep: NonNullable<HostReport[`upkeep`]> }>();
    for (const report of reports) {
        if (report.upkeep === undefined) {
            continue;
        }
        const key = reporterOf(report);
        const held = newest.get(key);
        const at = Date.parse(report.at);
        if (held === undefined || at > held.at) {
            newest.set(key, { at, upkeep: report.upkeep });
        }
    }
    const rows = new Map<string, { machines: number; holding: number; found: number; fixed: number; kinds: Record<string, number> }>();
    for (const { upkeep } of newest.values()) {
        const version = upkeep.agentVersion ?? `unknown`;
        const row = rows.get(version) ?? { machines: 0, holding: 0, found: 0, fixed: 0, kinds: {} };
        row.machines += 1;
        row.holding += uncleared(upkeep) > 0 ? 1 : 0;
        row.found += upkeep.found;
        row.fixed += upkeep.fixed;
        for (const [kind, count] of Object.entries(upkeep.kinds ?? {})) {
            row.kinds[kind] = (row.kinds[kind] ?? 0) + count;
        }
        rows.set(version, row);
    }
    // Semver order, so a prerelease sorts below its release and "unknown" (which does not parse) below everything.
    return [...rows.entries()].map(([version, row]) => ({ version, ...row })).toSorted((left, right) => compareVersions(right.version, left.version));
};

/** The digest's line, when machines on the newest agent still hold leftovers their own pass could not clear. It can wait:
 *  each owner sees their own, and the operator has nothing to press. Pure. */
export const convergenceDigestLines = (rows: readonly ConvergenceRow[]): SweptLine[] => {
    const newest = rows.find((row) => row.version !== `unknown`);
    if (newest === undefined || newest.holding === 0) {
        return [];
    }
    const kinds = Object.entries(newest.kinds)
        .filter(([kind]) => !REPORT_ONLY_KINDS.has(kind))
        .toSorted(([, left], [, right]) => right - left)
        .slice(0, 5)
        .map(([kind, count]) => `${kind} ${count}`)
        .join(`, `);
    return [
        {
            severity: `info`,
            title: `${newest.holding} of ${newest.machines} ${newest.machines === 1 ? `machine` : `machines`} on agent ${newest.version} still hold leftovers their upkeep could not clear`,
            subject: `Machine leftovers`,
            state: `${newest.holding} of ${newest.machines} not cleared`,
            ...(kinds === `` ? {} : { detail: `Found on them: ${kinds}. Their owners see each on This device; \`intentic-machine doctor\` there says why.` }),
        },
    ];
};

/** The host reports posted in the last week, across every sandbox row. */
export const recentHostReports = async (prisma: PrismaClient): Promise<HostReport[]> => {
    const since = new Date(Date.now() - REPORT_WINDOW_MS);
    const rows = await prisma.sandbox.findMany({ where: { updatedAt: { gt: since }, hostReport: { not: Prisma.DbNull } }, select: { hostReport: true } });
    return rows.flatMap((row) => hostReportsOf(row.hostReport)).filter((report) => Date.parse(report.at) > since.getTime());
};
