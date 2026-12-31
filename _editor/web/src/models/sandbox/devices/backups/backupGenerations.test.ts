import type { DeviceBackups } from "@intentic/sandbox-contract/schemas/device-backups";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { box, computer, facts, GIB, NOW } from "../../../../testing/machines";
import { machineRows } from "../deviceRows";
import { checkWords, doubtWords, folderWords, generationPlaces, generationSize, keptCount, outsideLate, outsideStanding, outsideWords, rowTrouble, testWords, troubleWords } from "./backupGenerations";
import { backupDoorOf, backupRows, dailyWords, foldRunLine, startRun } from "./deviceBackups";

// The generations a computer keeps, the looks at them and its copy outside, read without mounting the page: what each row
// says, what is asked of the reader once rather than per sandbox, and what an agent that keeps one of each says instead.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const several = facts({ features: [`backup-drive`, `restore-create`, `backup-delete`, `backup-generations`] });
const rowsOf = (backups: Record<string, DeviceBackups | undefined>, device: Partial<Device> = {}) => {
    const sandboxes = Object.entries(backups).map(([slug, said]) => box(slug, { lastBackup: { at: NOW - 20 * HOUR, repo: `/b/${slug}` }, ...(said === undefined ? {} : { backups: said }) }));
    const [machine] = machineRows([computer(`rog`, { facts: several, sandboxes, ...device })], undefined, NOW);
    const door = machine === undefined ? undefined : backupDoorOf(machine);
    return door === undefined ? [] : backupRows(door, NOW);
};
const generation = (days: number, over: object = {}) => ({ id: `0000000${String(days)}`, at: NOW - 20 * HOUR - days * DAY, bytes: 2 * GIB, files: 41_236, ...over });

test(`reads the generations only from an agent that keeps them`, () => {
    const backups = { generations: [generation(0), generation(1)] };
    expect(rowsOf({ ada: backups })[0]?.backups).toEqual(backups);
    expect(rowsOf({ ada: backups }, { facts: facts() })[0]).toMatchObject({ backups: undefined, trouble: undefined });
    expect(keptCount(backups)).toBe(2);
    expect(keptCount({ generations: [] })).toBeUndefined();
});

// The place outside

test(`asks for a place while nobody has said, and takes no for an answer`, () => {
    const unsaid = outsideStanding(rowsOf({ ada: { generations: [generation(0)] }, bob: {} }), NOW);
    expect(unsaid).toEqual({ kind: `unsaid` });
    expect(outsideWords(unsaid, NOW)).toContain(`disk fails`);
    expect(outsideStanding(rowsOf({ ada: { outside: { place: null } }, bob: { outside: { place: null } } }), NOW)).toEqual({ kind: `declined` });
});

test(`judges the place by its oldest copy, and names the sandboxes that are behind`, () => {
    const rows = rowsOf({
        ada: { outside: { place: `/mnt/nas`, at: NOW - 5 * HOUR } },
        bob: { outside: { place: `/mnt/nas`, at: NOW - 8 * DAY, said: `The drive is not there.` } },
        cid: { outside: { place: `/mnt/nas` } },
    });
    const standing = outsideStanding(rows, NOW);
    expect(standing).toEqual({ kind: `set`, place: `/mnt/nas`, at: NOW - 8 * DAY, late: [`bob`, `cid`], all: false, said: `The drive is not there.` });
    expect(outsideLate(standing)).toBe(true);
    const fresh = outsideStanding(rowsOf({ ada: { outside: { place: `/mnt/nas`, at: NOW - 6 * DAY } } }), NOW);
    expect([outsideLate(fresh), outsideWords(fresh, NOW)]).toEqual([false, `Newest 6d ago`]);
});

test(`counts a backup taken onto a drive by hand as a copy, with no place of its own`, () => {
    expect(outsideStanding(rowsOf({ ada: { outside: { at: NOW - 2 * DAY, repo: `/media/usb/ada` } } }), NOW)).toEqual({ kind: `byHand`, at: NOW - 2 * DAY });
});

// What is wrong

test(`says a sandbox's own trouble on its row, and the late copy outside only on the computer's`, () => {
    const [damaged] = rowsOf({ ada: { check: { at: NOW - DAY, result: `damaged`, said: `Pack ID does not match` } } });
    expect(rowTrouble(damaged!)?.kind).toBe(`damaged`);
    const [late] = rowsOf({ ada: { generations: [generation(0)], outside: { place: `/mnt/nas`, at: NOW - 9 * DAY } } });
    expect(late?.trouble?.kind).toBe(`outsideOld`);
    expect(rowTrouble(late!)).toBeUndefined();
});

test(`names the computer in every trouble, and says what is kept while one is doubted`, () => {
    const said = (kind: `outsideNone` | `outsideOld` | `old` | `doubted` | `restoreFailed` | `damaged`, over = {}) => troubleWords({ kind, since: NOW - 9 * DAY, ...over }, `rog`, NOW);
    for (const kind of [`outsideNone`, `outsideOld`, `old`, `doubted`, `restoreFailed`, `damaged`] as const) {
        expect(said(kind)).toContain(`rog`);
    }
    expect(said(`doubted`, { doubt: `no-workspace` })).toContain(`no workspace`);
    expect(said(`doubted`, { doubt: `a-word-of-a-newer-ic` })).toContain(`far smaller`);
    expect(said(`damaged`, { outside: true })).toContain(`outside rog`);
});

// The looks at them

test(`says each look with its day, and the worse of the two places first`, () => {
    expect(checkWords(undefined, NOW)).toEqual({ text: `Not yet: a part is read back every week`, tone: `default` });
    expect(checkWords({ check: { at: NOW - 2 * DAY, result: `ok`, part: 3, parts: 8 } }, NOW)).toEqual({ text: `2d ago, nothing damaged (part 3 of 8)`, tone: `success` });
    const both: DeviceBackups = { check: { at: NOW - DAY, result: `ok` }, outsideCheck: { at: NOW - 6 * DAY, result: `damaged`, said: `Pack ID does not match` } };
    expect(checkWords(both, NOW)).toEqual({ text: `Damaged, found 6d ago. Pack ID does not match`, tone: `danger` });
    expect(testWords({ test: { at: NOW - 2 * DAY, result: `ok`, files: 48, database: true } }, NOW).text).toBe(`2d ago, 48 files restored and its database opened`);
    expect(testWords({ test: { at: NOW - 2 * DAY, result: `failed`, said: `its database did not open` } }, NOW)).toEqual({ text: `Failed 2d ago. its database did not open`, tone: `danger` });
});

// One generation

test(`says what one holds, and why it is doubted`, () => {
    expect(generationSize(generation(0))).toBe(`41,236 files · 2.0 GiB`);
    expect(generationSize({})).toBeUndefined();
    expect(doubtWords(undefined)).toBeUndefined();
    expect(doubtWords(`fewer-files`)).toBe(doubtWords(`smaller`));
    expect(generationPlaces({ generations: [generation(0)], outside: { place: `/mnt/nas`, generations: [] } }).map((place) => place.from)).toEqual([`here`]);
    const holds = { ...generation(0), looseFiles: 3, conversations: true, definition: true, key: true };
    expect(folderWords({ ...holds, folders: [`docs`, `shop`], folderCount: 2 })).toBe(`docs and shop`);
    expect(folderWords({ ...holds, folders: [`a`, `b`, `c`, `d`, `e`, `f`, `g`], folderCount: 45 })).toBe(`a, b, c, d, e, f and 39 more`);
    expect(folderWords({ ...holds, folders: [], folderCount: 0 })).toBe(`3 files, no folders`);
});

test(`says what the round keeps by what the agent keeps`, () => {
    expect(dailyWords(true, { kind: `kept`, bytes: 2 * GIB })).toContain(`one encrypted copy`);
    expect(dailyWords(true, { kind: `kept`, bytes: 2 * GIB }, true)).toContain(`4 weeks of each sandbox: 2.0 GiB`);
    expect(dailyWords(false, { kind: `unknown` }, true)).toContain(`Off.`);
});

test(`keeps the new folder a restore put its files into`, () => {
    const run = foldRunLine(startRun(``, [{ slug: `ada`, name: `Ada` }], { going: `going`, ended: `ended` }), { kind: `sandbox`, slug: `ada`, result: `done`, folder: `/tmp/ada-00000001` });
    expect(run.states[`ada`]?.into).toBe(`/tmp/ada-00000001`);
    expect(run.said?.ended).toBe(`ended`);
});
