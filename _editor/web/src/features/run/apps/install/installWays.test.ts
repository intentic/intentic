import type { AppFile, AppFit, AppJob, AppPlaceInfo, AppsState, AppSourceStatus, InstalledApp } from "@intentic/sandbox-contract/schemas/native-apps";
import { appOf, installWays, jobFor, wayKey } from "./installWays";
import { endOf, hasWizard, heard, type Installing } from "./installing";

// What a press on an installer offers first, for whom, and how one that was started is followed to its end.

const MARK = { color: `#123456` };
const SANDBOX: AppPlaceInfo = { place: `sandbox`, label: `Sandbox`, os: `linux`, online: true };
const PC: AppPlaceInfo = { place: `device:pc`, label: `pc`, os: `windows`, online: true, files: [`.exe`, `.msi`] };
const source = (files: readonly string[]): AppSourceStatus => ({ source: `apps`, label: `Apps`, files: [...files] });

const FIT: AppFit = { listing: `discord`, place: `sandbox`, source: `debian`, build: `linux`, how: `Debian package`, verdict: `works`, facts: [], shots: [], recommended: true };
const HAVE: InstalledApp = { key: `debian:discord`, place: `sandbox`, source: `debian`, listing: `discord`, build: `linux`, name: `Discord`, mark: MARK, running: false, opens: `browsers`, removable: true };
const SETUP: AppFile = { file: `DiscordSetup.exe`, size: 1, build: `windows`, name: `Discord`, mark: MARK, listing: `discord` };
const NEEDS: AppFile = { ...SETUP, support: { what: `windows`, bytes: 1, restarts: false } };

const state = (over: Partial<AppsState> = {}): AppsState => ({ places: [SANDBOX], listings: [], fits: [], installed: [], jobs: [], sources: [source([`.deb`, `.appimage`])], ...over });
const WINE = [source([`.deb`]), source([`.exe`, `.msi`])];
const ways = (now: AppsState, file: AppFile, onWindows = false): readonly string[] => installWays(now, file, onWindows).map(wayKey);

it(`offers the catalog's version for this system before the Windows file, and the app that is here before both`, () => {
    expect(ways(state({ fits: [FIT], sources: WINE }), SETUP)).toEqual([`catalog`, `here`]);
    expect(ways(state({ fits: [FIT], installed: [HAVE], sources: WINE }), SETUP)).toEqual([`have`, `here`]);
    // One the catalog has and nothing here runs, and one it does not know.
    expect(ways(state({ fits: [{ ...FIT, verdict: `blocked` }], sources: WINE }), SETUP)).toEqual([`here`]);
    expect(ways(state({ fits: [FIT], sources: WINE }), { ...SETUP, listing: undefined })).toEqual([`here`]);
});

it(`puts a Windows computer first for a reader at one, and before a sandbox that would have to grow`, () => {
    const places = [SANDBOX, PC];
    expect(ways(state({ places, fits: [FIT], sources: WINE }), SETUP)).toEqual([`catalog`, `here`, `device:pc`]);
    expect(ways(state({ places, fits: [FIT], sources: WINE }), SETUP, true)).toEqual([`device:pc`, `catalog`, `here`]);
    expect(ways(state({ places }), NEEDS)).toEqual([`device:pc`, `here`]);
    // Switched off, and from before it took a file.
    expect(ways(state({ places: [SANDBOX, { ...PC, block: `offline` }, { ...PC, place: `device:old`, files: undefined }] }), NEEDS)).toEqual([`here`]);
});

it(`offers a package for this system as it is, and none of a file that is broken or for another`, () => {
    const deb: AppFile = { ...SETUP, file: `discord.deb`, build: `linux` };
    expect(ways(state({ fits: [FIT], installed: [HAVE] }), deb)).toEqual([`here`]);
    expect(ways(state({ places: [SANDBOX, PC], sources: WINE }), { ...SETUP, listing: undefined, problem: `Not a program.` })).toEqual([]);
    expect(ways(state({ fits: [FIT] }), { ...deb, file: `discord.rpm` })).toEqual([`catalog`]);
    expect(ways(state(), { ...deb, file: `discord.rpm` })).toEqual([]);
});

const job = (over: Partial<AppJob> = {}): AppJob => ({
    id: `file-1`,
    op: `install`,
    place: `sandbox`,
    source: `apps`,
    name: `Kiln Planner`,
    mark: MARK,
    phase: `install`,
    fixable: false,
    file: `downloads/Kiln.exe`,
    startedAt: `2026-12-31T09:00:00Z`,
    updatedAt: `2026-12-31T09:00:00Z`,
    ...over,
});
const KILN: InstalledApp = { ...HAVE, key: `windows:kiln`, listing: undefined, name: `Kiln-Planner` };
const started = (over: Partial<Installing> = {}): Installing => ({ path: `downloads/Kiln.exe`, name: `Kiln.exe`, at: `box`, app: `Kiln Planner`, way: { kind: `here`, support: undefined }, job: job(), ...over });

it(`finds the newest install of a file, and the app one left by its key, its listing or its name`, () => {
    const later = job({ id: `file-2`, startedAt: `2026-12-31T10:00:00Z` });
    expect(jobFor(state({ jobs: [job(), later, job({ id: `x`, file: `other.exe`, startedAt: `2026-12-31T11:00:00Z` })] }), `downloads/Kiln.exe`)).toBe(later);
    expect(appOf(state({ installed: [HAVE, KILN] }), job())).toBe(KILN);
    expect(appOf(state({ installed: [KILN, HAVE] }), job({ key: HAVE.key }))).toBe(HAVE);
    expect(appOf(state({ installed: [{ ...KILN, place: `device:pc` }] }), job())).toBeUndefined();
});

it(`follows one to its end, which stays once it was heard`, () => {
    // The list may be from before it began.
    const fresh = started();
    expect(heard(fresh, state())).toBe(fresh);
    const listed = heard(fresh, state({ jobs: [job({ phase: `waiting`, window: `0x1` })] }))!;
    expect([hasWizard(listed), endOf(listed)]).toEqual([true, undefined]);
    const done = heard(listed, state({ jobs: [job({ phase: `done` })], installed: [KILN] }))!;
    expect([endOf(done), done.landed]).toEqual([`done`, KILN]);
    expect(heard(done, state())).toBe(done);
});

it(`takes one that left the list for done where its app is there, and else for stopped`, () => {
    const listed = started({ listed: true });
    expect(endOf(heard(listed, state({ installed: [KILN] }))!)).toBe(`done`);
    expect(heard(listed, state())).toBeUndefined();
    expect(heard(listed, state({ jobs: [job({ phase: `cancelled` })] }))).toBeUndefined();
});

it(`has no wizard to show for an installer that is open on another computer's screen`, () => {
    expect(hasWizard(started({ job: job({ phase: `waiting`, place: `device:pc`, window: `1` }) }))).toBe(false);
    expect(endOf(started({ job: undefined, refused: `No room.` }))).toBe(`failed`);
});
