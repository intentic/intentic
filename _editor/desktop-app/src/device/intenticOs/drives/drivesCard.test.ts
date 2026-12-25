import type { OsDriveImportEnd } from "../../../osSettings";
import { copyEndOf, copyTargetsOf, folderOf, folderRefused, foldCopy, shareOf } from "./drivesCard";

const END: OsDriveImportEnd = {
    device: `/dev/sda1`,
    sandbox: `work`,
    outcome: `done`,
    copied: null,
    code: 0,
    timedOut: false,
    reason: null,
    log: `/logs/import.log`,
    ran: true,
};
const COPY = { device: `/dev/sda1`, sandbox: `work` };

it(`lists each sandbox on this computer once, by its name else its slug`, () => {
    const listed = [{ slug: `work`, name: `Work` }, { slug: `alpha`, name: undefined }, { slug: `work`, name: `Work again` }, { slug: `photos`, name: ` ` }];
    expect(copyTargetsOf(listed)).toEqual([
        { slug: `alpha`, name: `alpha` },
        { slug: `photos`, name: `photos` },
        { slug: `work`, name: `Work` },
    ]);
});

it(`takes a folder inside the sandbox's /work, and never one out of it`, () => {
    expect([folderOf(``), folderOf(`  /Photos/2026/ `)]).toEqual([undefined, `Photos/2026`]);
    expect([``, `Photos/2026`, `/Photos/`].map(folderRefused)).toEqual([false, false, false]);
    expect([`../etc`, `a//b`, `-rf`].map(folderRefused)).toEqual([true, true, true]);
});

it(`follows a copy from its start or part way to its own end, and no other drive's`, () => {
    const started = foldCopy(undefined, { kind: `started`, ...COPY });
    expect(started).toEqual({ ...COPY, bytes: 0, total: 0 });
    const halfway = foldCopy(started, { kind: `progress`, ...COPY, bytes: 5, total: 10 });
    expect(halfway).toEqual({ ...COPY, bytes: 5, total: 10 });
    expect([started, halfway, { ...COPY, bytes: 5, total: 4 }].map((copy) => copy && shareOf(copy))).toEqual([undefined, 0.5, 1]);
    // A refused copy of another drive ends, and this one goes on.
    expect(foldCopy(halfway, { kind: `exit`, ...END, device: `/dev/sdb1`, outcome: `busy`, ran: false })).toEqual(halfway);
    expect(foldCopy(halfway, { kind: `exit`, ...END })).toBeUndefined();
    expect(copyEndOf({ kind: `exit`, ...END })).toEqual(END);
    expect(foldCopy(undefined, { kind: `progress`, ...COPY, bytes: 5, total: 10 })).toEqual(halfway);
});

it(`keeps the one folder this window asked for through its copy, and drops it for another drive's`, () => {
    const from = `DCIM/100CANON`;
    const started = foldCopy({ ...COPY, bytes: 0, total: 0, from }, { kind: `started`, ...COPY });
    expect(foldCopy(started, { kind: `progress`, ...COPY, bytes: 3, total: 9 })?.from).toBe(from);
    expect(foldCopy(started, { kind: `started`, device: `/dev/sdb1`, sandbox: `work` })?.from).toBeUndefined();
});
