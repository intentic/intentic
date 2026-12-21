import { nextFloorDigestLines, strandedBy, type VersionedSandbox, versionCounts, versionDayRows, versionHistory } from "./admin-versions.js";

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

    // The editor never calls these too old either: a checkout's build has nothing to update to, and no version is no evidence.
    it(`never strands a checkout's build or a daemon of unknown age`, () => {
        expect(strandedBy([box(`0.0.0`, `a@x.test`, 0), box(null, `b@x.test`, 0)], `9.0.0`).sandboxes).toBe(0);
    });

    it(`lists at most fifty owners and says when it left some out`, () => {
        const many = Array.from({ length: 51 }, (_, index) => box(`1.250.0`, `owner${index}@x.test`, 1));
        const below = strandedBy(many, `1.300.0`);
        expect([below.sandboxes, below.owners.length, below.ownersTruncated]).toEqual([51, 50, true]);
    });
});

describe(`nextFloorDigestLines`, () => {
    it(`says nothing while no raise is planned`, () => {
        expect(nextFloorDigestLines(FLEET, undefined)).toEqual([]);
    });

    it(`counts who a planned raise would strand`, () => {
        const [line] = nextFloorDigestLines(FLEET, `1.400.0`);
        expect(line?.title).toBe(`3 active sandboxes run below the planned daemon floor 1.400.0 (3 on owners' machines, 0 hosted)`);
        expect(line?.detail).toContain(`2 owners`);
    });

    it(`says when the raise strands nobody, so the floor can move`, () => {
        const [line] = nextFloorDigestLines(FLEET, `1.250.0`);
        expect(line?.title).toBe(`No sandbox heard from in 30 days runs below the planned daemon floor 1.250.0`);
    });
});

describe(`the daily version rows`, () => {
    it(`count a sandbox on the day when it was heard from that day or later`, () => {
        const rows = versionDayRows(FLEET, daysAgo(1).toISOString().slice(0, 10));
        expect(rows.toSorted((left, right) => left.version.localeCompare(right.version) || Number(left.hosted) - Number(right.hosted))).toEqual([
            { day: `2026-12-20`, version: `0.0.0`, hosted: false, sandboxes: 1 },
            { day: `2026-12-20`, version: `1.465.0`, hosted: false, sandboxes: 1 },
            { day: `2026-12-20`, version: `1.465.0`, hosted: true, sandboxes: 1 },
        ]);
    });

    it(`read back as one row per day and version, both lanes side by side, oldest day first`, () => {
        expect(
            versionHistory([
                { day: `2026-12-20`, version: `1.465.0`, hosted: true, sandboxes: 2 },
                { day: `2026-12-19`, version: `1.300.0`, hosted: false, sandboxes: 4 },
                { day: `2026-12-20`, version: `1.465.0`, hosted: false, sandboxes: 3 },
                { day: `2026-12-19`, version: `1.465.0`, hosted: false, sandboxes: 1 },
            ]),
        ).toEqual([
            { day: `2026-12-19`, version: `1.465.0`, hosted: 0, ownMachine: 1 },
            { day: `2026-12-19`, version: `1.300.0`, hosted: 0, ownMachine: 4 },
            { day: `2026-12-20`, version: `1.465.0`, hosted: 2, ownMachine: 3 },
        ]);
    });
});
