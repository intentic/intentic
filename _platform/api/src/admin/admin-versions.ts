import type { AdminVersions } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import { daemonBelowFloor, NEXT_DAEMON_FLOOR, OLDEST_SUPPORTED_DAEMON } from "@intentic/sandbox-contract/state/daemon-floor";
import { compareVersions } from "@intentic/sandbox-contract/state/versions";
import { utcDayOf } from "@intentic/sandbox-contract/time/zone";
import type { Config } from "../config.js";
import { DAY_MS } from "../durations.js";
import { internalAccountMatcher } from "../me/internal-accounts.js";
import type { SweptLine } from "./admin-digest.js";
import { recentHostReports, upkeepConvergence } from "./upkeep-convergence.js";

/* WHICH RELEASES THE SANDBOXES OUT THERE RUN (2026-12-21). Legacy branches kept for an older daemon can only go once no
 * sandbox anybody still uses needs them, and until now nothing said how many that was. Every registered daemon already
 * names its version on its hourly announce (`sandbox.daemonVersion`, announce-row.ts), so this adds no collection: it
 * counts what the rows hold, over sandboxes heard from in the last 30 days and not removed, with the team's own accounts
 * left out (me/internal-accounts.ts). A sandbox registered with another platform, or with none, is never seen here,
 * which is why a floor raise still gives notice first (NEXT_DAEMON_FLOOR) rather than reading silence as absence.
 *
 * Three readers: `admin.versions` (the panel), the daily rollup (one `sandbox_version_day` row per version and lane, so
 * the upgrade curve outlives each row's latest version), and the digest (a line while a raise is planned). */

// Heard from within this window counts as a sandbox somebody still runs; the week is the "still active" subset.
const ACTIVE_WINDOW_MS = 30 * DAY_MS;
const WEEK_MS = 7 * DAY_MS;
// The owners a candidate floor would strand, listed so they can be told first.
const OWNERS_SHOWN = 50;
const HISTORY_DAYS = 90;

// How a row with no version reads: a daemon from before announces named one, or one whose version did not parse.
const UNKNOWN_VERSION = `unknown`;

export interface VersionedSandbox {
    readonly version: string | null;
    readonly hosted: boolean;
    readonly lastSeenAt: Date;
    readonly email: string;
}

type Below = NonNullable<AdminVersions[`below`]>;

/** Sandboxes per version and lane, newest version first, `unknown` last. Pure. */
export const versionCounts = (sandboxes: readonly VersionedSandbox[], now: Date): AdminVersions[`daemons`] => {
    const weekStart = now.getTime() - WEEK_MS;
    const rows = new Map<string, { hosted: number; ownMachine: number; lastWeek: number }>();
    for (const sandbox of sandboxes) {
        const version = sandbox.version ?? UNKNOWN_VERSION;
        const row = rows.get(version) ?? { hosted: 0, ownMachine: 0, lastWeek: 0 };
        row[sandbox.hosted ? `hosted` : `ownMachine`] += 1;
        row.lastWeek += sandbox.lastSeenAt.getTime() >= weekStart ? 1 : 0;
        rows.set(version, row);
    }
    // compareVersions sorts what does not parse (`unknown`) below every release.
    return [...rows.entries()].map(([version, row]) => ({ version, ...row })).toSorted((left, right) => compareVersions(right.version, left.version));
};

/** Who `candidate` would strand: sandboxes on a released daemon older than it, by owner, most sandboxes first. A checkout's
 * build and a daemon of unknown age are never counted, as the editor never calls them too old. Pure. */
export const strandedBy = (sandboxes: readonly VersionedSandbox[], candidate: string): Below => {
    const stranded = sandboxes.filter((sandbox) => daemonBelowFloor(sandbox.version ?? undefined, candidate));
    const owners = new Map<string, { sandboxes: number; versions: Set<string>; lastSeenAt: Date }>();
    for (const sandbox of stranded) {
        const owner = owners.get(sandbox.email) ?? { sandboxes: 0, versions: new Set<string>(), lastSeenAt: sandbox.lastSeenAt };
        owner.sandboxes += 1;
        owner.versions.add(sandbox.version ?? UNKNOWN_VERSION);
        owner.lastSeenAt = sandbox.lastSeenAt > owner.lastSeenAt ? sandbox.lastSeenAt : owner.lastSeenAt;
        owners.set(sandbox.email, owner);
    }
    const listed = [...owners.entries()]
        .toSorted(([, left], [, right]) => right.sandboxes - left.sandboxes || right.lastSeenAt.getTime() - left.lastSeenAt.getTime())
        .map(([email, owner]) => ({
            email,
            sandboxes: owner.sandboxes,
            versions: [...owner.versions].toSorted(compareVersions),
            lastSeenAt: owner.lastSeenAt.toISOString(),
        }));
    return {
        sandboxes: stranded.length,
        hosted: stranded.filter((sandbox) => sandbox.hosted).length,
        ownMachine: stranded.filter((sandbox) => !sandbox.hosted).length,
        owners: listed.slice(0, OWNERS_SHOWN),
        ownersTruncated: listed.length > OWNERS_SHOWN,
    };
};

/** The digest's line while a raise is planned: who it would strand, or that nobody active would be. Pure. */
export const nextFloorDigestLines = (sandboxes: readonly VersionedSandbox[], next: string | undefined): SweptLine[] => {
    if (next === undefined) {
        return [];
    }
    const below = strandedBy(sandboxes, next);
    if (below.sandboxes === 0) {
        return [
            {
                severity: `warning`,
                title: `No sandbox heard from in 30 days runs below the planned daemon floor ${next}`,
                subject: `Daemon floor ${next}`,
                state: `nobody below it, ready to raise`,
                detail: `OLDEST_SUPPORTED_DAEMON can move to it; _tools/scripts/release/compat-floor-plan.mjs lists the compat branches that retires.`,
            },
        ];
    }
    const owners = below.owners.length + (below.ownersTruncated ? 1 : 0);
    return [
        {
            severity: `warning`,
            title: `${below.sandboxes} active ${below.sandboxes === 1 ? `sandbox runs` : `sandboxes run`} below the planned daemon floor ${next} (${below.ownMachine} on owners' machines, ${below.hosted} hosted)`,
            subject: `Daemon floor ${next}`,
            state: `${below.sandboxes} active below it`,
            detail: `${owners}${below.ownersTruncated ? `+` : ``} ${owners === 1 ? `owner` : `owners`}; who they are is admin.versions. Their editor already says support is ending.`,
        },
    ];
};

/** Every sandbox heard from in the last 30 days and not removed, the team's own accounts left out, with how many were. */
export const activeVersionedSandboxes = async (
    prisma: PrismaClient,
    config: Config,
    now: Date,
): Promise<{ readonly sandboxes: VersionedSandbox[]; readonly internalLeftOut: number }> => {
    const internal = internalAccountMatcher(config);
    const rows = await prisma.sandbox.findMany({
        where: { lastSeenAt: { gte: new Date(now.getTime() - ACTIVE_WINDOW_MS) }, removedAt: null },
        select: { daemonVersion: true, lastSeenAt: true, owner: { select: { email: true } }, hosted: { select: { id: true } } },
    });
    const sandboxes: VersionedSandbox[] = [];
    let internalLeftOut = 0;
    for (const row of rows) {
        if (row.lastSeenAt === null) {
            continue;
        }
        if (internal(row.owner.email)) {
            internalLeftOut += 1;
            continue;
        }
        sandboxes.push({ version: row.daemonVersion, hosted: row.hosted !== null, lastSeenAt: row.lastSeenAt, email: row.owner.email });
    }
    return { sandboxes, internalLeftOut };
};

/** A closed UTC day's per-version counts by lane: a sandbox counts when it was heard from on `day` or later, at the
 * version it names now. Pure. */
export const versionDayRows = (sandboxes: readonly VersionedSandbox[], day: string): { day: string; version: string; hosted: boolean; sandboxes: number }[] => {
    const dayStart = new Date(`${day}T00:00:00Z`);
    const counts = new Map<string, { day: string; version: string; hosted: boolean; sandboxes: number }>();
    for (const sandbox of sandboxes) {
        if (sandbox.lastSeenAt < dayStart) {
            continue;
        }
        const version = sandbox.version ?? UNKNOWN_VERSION;
        const key = `${version}\u0000${sandbox.hosted}`;
        const row = counts.get(key) ?? { day, version, hosted: sandbox.hosted, sandboxes: 0 };
        row.sandboxes += 1;
        counts.set(key, row);
    }
    return [...counts.values()];
};

/** The day's rows, rewritten whole so a second pass on the same day replaces rather than adds. */
export const rollupVersionDay = async (prisma: PrismaClient, day: string, sandboxes: readonly VersionedSandbox[]): Promise<number> => {
    const rows = versionDayRows(sandboxes, day);
    await prisma.$transaction([prisma.sandboxVersionDay.deleteMany({ where: { day } }), prisma.sandboxVersionDay.createMany({ data: rows })]);
    return rows.length;
};

/** The rollup rows as history: one row per day and version, both lanes side by side, oldest day first. Pure. */
const versionHistory = (rows: readonly { day: string; version: string; hosted: boolean; sandboxes: number }[]): AdminVersions[`history`] => {
    const merged = new Map<string, { day: string; version: string; hosted: number; ownMachine: number }>();
    for (const row of rows) {
        const key = `${row.day}\u0000${row.version}`;
        const entry = merged.get(key) ?? { day: row.day, version: row.version, hosted: 0, ownMachine: 0 };
        entry[row.hosted ? `hosted` : `ownMachine`] += row.sandboxes;
        merged.set(key, entry);
    }
    return [...merged.values()].toSorted((left, right) => left.day.localeCompare(right.day) || compareVersions(right.version, left.version));
};

export const adminVersions = async (
    prisma: PrismaClient,
    config: Config,
    input: { readonly floor?: string | undefined },
): Promise<AdminVersions> => {
    const at = new Date();
    const historySince = utcDayOf(at.getTime() - HISTORY_DAYS * DAY_MS);
    const [{ sandboxes, internalLeftOut }, reports, historyRows] = await Promise.all([
        activeVersionedSandboxes(prisma, config, at),
        recentHostReports(prisma),
        prisma.sandboxVersionDay.findMany({ where: { day: { gte: historySince } }, select: { day: true, version: true, hosted: true, sandboxes: true } }),
    ]);
    const candidate = input.floor ?? NEXT_DAEMON_FLOOR ?? null;
    return {
        floor: OLDEST_SUPPORTED_DAEMON,
        nextFloor: NEXT_DAEMON_FLOOR ?? null,
        candidate,
        internalLeftOut,
        daemons: versionCounts(sandboxes, at),
        below: candidate === null ? null : strandedBy(sandboxes, candidate),
        agents: upkeepConvergence(reports).map(({ version, machines }) => ({ version, machines })),
        history: versionHistory(historyRows),
    };
};
