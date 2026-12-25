import { strandedBy, type VersionedSandbox, versionCounts, versionDayRows } from "./admin-versions.js";

const NOW = new Date(`2026-12-21T12:00:00Z`);
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * 86_400_000);

const box = (version: string | null, email: string, seenDaysAgo: number, hosted = false): VersionedSandbox => ({
    version,
    hosted,
    lastSeenAt: daysAgo(seenDaysAgo),
    email,
});

const FLEET: readonly VersionedSandbox[] = [
    box(`1.465.0`, `ada@customer.test`, 0, true),
    box(`1.465.0`, `bo@customer.test`, 1),
    box(`1.300.0`, `cy@customer.test`, 3),
    box(`1.300.0`, `cy@customer.test`, 20),
    box(`1.250.0`, `di@customer.test`, 12),
    box(`0.0.0`, `dev@customer.test`, 0),
    box(null, `old@customer.test`, 2),
];

describe(`versionCounts`, () => {
    it(`counts sandboxes per version by lane, newest first, unknown last, with how many were heard from this week`, () => {
        expect(versionCounts(FLEET, NOW)).toEqual([
            { version: `1.465.0`, hosted: 1, ownMachine: 1, lastWeek: 2 },
            { version: `1.300.0`, hosted: 0, ownMachine: 2, lastWeek: 1 },
            { version: `1.250.0`, hosted: 0, ownMachine: 1, lastWeek: 0 },
            { version: `0.0.0`, hosted: 0, ownMachine: 1, lastWeek: 1 },
            { version: `unknown`, hosted: 0, ownMachine: 1, lastWeek: 1 },
        ]);
    });
});

describe(`strandedBy`, () => {
    it(`counts only released daemons older than the candidate, by owner, most sandboxes first`, () => {
        expect(strandedBy(FLEET, `1.400.0`)).toEqual({
            sandboxes: 3,
            hosted: 0,
            ownMachine: 3,
            owners: [
                { email: `cy@customer.test`, sandboxes: 2, versions: [`1.300.0`], lastSeenAt: daysAgo(3).toISOString() },
                { email: `di@customer.test`, sandboxes: 1, versions: [`1.250.0`], lastSeenAt: daysAgo(12).toISOString() },
            ],
            ownersTruncated: false,
        });
    });
});

describe(`the daily version rows`, () => {
    it(`count a sandbox heard from that day or later, by lane`, () => {
        const rows = versionDayRows(FLEET, daysAgo(1).toISOString().slice(0, 10));
        expect(rows.toSorted((left, right) => left.version.localeCompare(right.version) || Number(left.hosted) - Number(right.hosted))).toEqual([
            { day: `2026-12-20`, version: `0.0.0`, hosted: false, sandboxes: 1 },
            { day: `2026-12-20`, version: `1.465.0`, hosted: false, sandboxes: 1 },
            { day: `2026-12-20`, version: `1.465.0`, hosted: true, sandboxes: 1 },
        ]);
    });
});
