import type { AppFit, AppJob, AppListing, AppPlaceInfo, AppsState, InstalledApp } from "@intentic/sandbox-contract/schemas/native-apps";
import { dockOf, lacksWindows, opensFor, placeRows, recommendedPlace, rowAsks, tileAnswer } from "./nativeApps";

// The Apps view's programs with a window, read from one GET /apps answer: docks, Get apps' tiles and an app's page.

const SANDBOX_INFO: AppPlaceInfo = { place: `sandbox`, label: `Sandbox`, os: `linux`, online: true };
const PC: AppPlaceInfo = { place: `device:pc`, label: `pc`, os: `windows`, online: true };
const MAC: AppPlaceInfo = { place: `device:mac`, label: `mac`, os: `macos`, online: false, block: `offline` };

const listing = (id: string, over: Partial<AppListing> = {}): AppListing => ({
    id,
    name: id[0]!.toUpperCase() + id.slice(1),
    summary: `${id} summary`,
    category: `tools`,
    mark: { color: `#123456` },
    builds: [`linux`, `windows`],
    packages: {},
    ...over,
});

const fit = (over: Partial<AppFit> & Pick<AppFit, `listing` | `place`>): AppFit => ({
    source: `debian`,
    build: `linux`,
    how: `Debian package`,
    verdict: `works`,
    facts: [],
    shots: [],
    recommended: true,
    ...over,
});

const installed = (over: Partial<InstalledApp> & Pick<InstalledApp, `key` | `place`>): InstalledApp => ({
    source: `debian`,
    build: `linux`,
    name: `App`,
    mark: { color: `#123456` },
    running: false,
    opens: `browsers`,
    removable: true,
    ...over,
});

it(`opens an app on the screen of the sandbox's computer only for a reader at it`, () => {
    const own = installed({ key: `debian:gimp`, place: `sandbox`, opens: `screen` });
    expect(opensFor(own, true)).toBe(`screen`);
    expect(opensFor(own, false)).toBe(`browsers`);
    expect(opensFor(installed({ key: `debian:gimp`, place: `sandbox` }), true)).toBe(`browsers`);
    expect(opensFor(installed({ key: `device:pc:gimp`, place: `device:pc`, opens: `device` }), false)).toBe(`device`);
});

const job = (over: Partial<AppJob> & Pick<AppJob, `id` | `place` | `phase`>): AppJob => ({
    op: `install`,
    source: `debian`,
    name: `App`,
    mark: { color: `#123456` },
    fixable: false,
    startedAt: `2026-12-21T09:00:00Z`,
    updatedAt: `2026-12-21T09:00:00Z`,
    ...over,
});

const state = (over: Partial<AppsState> = {}): AppsState => ({
    places: [SANDBOX_INFO, PC, MAC],
    listings: [],
    fits: [],
    installed: [],
    jobs: [],
    sources: [],
    ...over,
});

it(`draws an app under the name its install gives it, with nothing wrong yet, until the install is over`, () => {
    const key = `wine:app:7z2409-x64`;
    const half = installed({ key, place: `sandbox`, name: `7z2409-x64`, problem: `Its installer left nothing to open.` });
    const docked = (phase: AppJob[`phase`]) => dockOf(state({ installed: [half], jobs: [job({ id: `1`, place: `sandbox`, key, name: `7-Zip`, phase })] }), `sandbox`);
    expect(docked(`waiting`)).toMatchObject([{ key, name: `7-Zip`, problem: undefined, job: { phase: `waiting` } }]);
    expect(docked(`failed`)).toMatchObject([{ key, name: `7-Zip`, problem: half.problem, job: undefined }]);
    expect(docked(`done`)).toMatchObject([{ key, name: `7z2409-x64`, problem: half.problem, job: undefined }]);
});

it(`offers Windows builds to the sandbox alone, and only until something here has them`, () => {
    const source = (id: string) => ({ source: id, label: id, files: [] });
    expect(lacksWindows(state({ sources: [source(`debian`)] }), `sandbox`)).toBe(true);
    expect(lacksWindows(state({ sources: [source(`debian`)] }), `device:pc`)).toBe(false);
    expect(lacksWindows(state({ sources: [source(`debian`), source(`intentic.windows-apps`)] }), `sandbox`)).toBe(false);
});

describe(`a lane's dock`, () => {
    it(`draws what is installed, then the installs on their way, then those that failed; a finished one is gone`, () => {
        const dock = dockOf(
            state({
                installed: [installed({ key: `debian:gimp`, place: `sandbox`, name: `GIMP`, running: true }), installed({ key: `device:pc:x`, place: `device:pc` })],
                jobs: [
                    job({ id: `1`, place: `sandbox`, phase: `download`, name: `Discord`, progress: { done: 5, total: 10 } }),
                    job({ id: `2`, place: `sandbox`, phase: `failed`, name: `ShareX`, error: `exit 2` }),
                    job({ id: `3`, place: `sandbox`, phase: `done`, name: `Done` }),
                    job({ id: `4`, place: `sandbox`, phase: `install`, op: `remove`, key: `debian:gimp` }),
                ],
            }),
            `sandbox`,
        );
        expect(dock.map((item) => [item.name, item.running, item.job?.id, item.problem])).toEqual([
            // The removal under way rides on the icon it takes out of the dock.
            [`GIMP`, true, `4`, undefined],
            [`Discord`, false, `1`, undefined],
            [`ShareX`, false, `2`, `exit 2`],
        ]);
    });

});

describe(`Get apps`, () => {
    it(`answers a tile with the first way that runs: a foreign build marked, issues marked, a block, or no way at all`, () => {
        const wine = fit({ listing: `npp`, place: `sandbox`, source: `intentic.windows-apps`, build: `windows`, how: `Windows build, in Wine`, verdict: `issues` });
        const blocked = fit({ listing: `resolve`, place: `sandbox`, verdict: `blocked`, note: `Needs a GPU` });
        const both = [fit({ listing: `discord`, place: `sandbox`, verdict: `blocked`, recommended: false }), fit({ listing: `discord`, place: `sandbox`, recommended: false, build: `linux` })];
        const answers = state({ fits: [wine, blocked, ...both] });
        expect(tileAnswer(answers, listing(`npp`, { builds: [`windows`] }), SANDBOX_INFO)).toEqual({ kind: `runs`, fit: wine, foreign: true, issues: true });
        expect(tileAnswer(answers, listing(`resolve`), SANDBOX_INFO)).toEqual({ kind: `blocked`, fit: blocked });
        expect(tileAnswer(answers, listing(`discord`), SANDBOX_INFO)).toMatchObject({ kind: `runs`, fit: both[1] });
        expect(tileAnswer(answers, listing(`mac-only`, { builds: [`macos`] }), PC)).toEqual({ kind: `none`, build: false });
        expect(tileAnswer(answers, listing(`npp`, { builds: [`windows`] }), PC)).toEqual({ kind: `none`, build: true });
    });

});

describe(`an app's page`, () => {
    const discord = [
        fit({ listing: `discord`, place: `sandbox`, recommended: false, source: `intentic.windows-apps`, build: `windows` }),
        fit({ listing: `discord`, place: `sandbox` }),
        fit({ listing: `discord`, place: `device:pc`, source: `device`, build: `windows`, how: `From winget` }),
        fit({ listing: `discord`, place: `device:mac`, source: `device`, build: `macos` }),
    ];

    it(`gives every place a row, its ways the source's pick first, with what is installed and the job going there`, () => {
        const rows = placeRows(
            state({
                fits: discord,
                installed: [installed({ key: `device:pc:discord`, place: `device:pc`, listing: `discord` })],
                jobs: [
                    job({ id: `old`, place: `sandbox`, listing: `discord`, phase: `failed`, updatedAt: `2026-12-20T09:00:00Z` }),
                    job({ id: `new`, place: `sandbox`, listing: `discord`, phase: `download`, updatedAt: `2026-12-21T09:00:00Z` }),
                ],
            }),
            `discord`,
        );
        expect(rows.map((row) => [row.place.place, row.fits.map((each) => each.build), row.installed?.key, row.job?.id])).toEqual([
            [`sandbox`, [`linux`, `windows`], undefined, `new`],
            [`device:pc`, [`windows`], `device:pc:discord`, undefined],
            [`device:mac`, [`macos`], undefined, undefined],
        ]);
    });

    it(`puts the one accent on the place asked about when it can take it, else on the first that can`, () => {
        const rows = placeRows(state({ fits: discord, installed: [installed({ key: `device:pc:discord`, place: `device:pc`, listing: `discord` })] }), `discord`);
        // Installed where it was asked about: its Open is the accent.
        expect(recommendedPlace(rows, `device:pc`)).toBe(`device:pc`);
        expect(recommendedPlace(rows, `device:mac`)).toBe(`sandbox`);
        expect(recommendedPlace(rows, undefined)).toBe(`sandbox`);
        const pcOnly = placeRows(state({ fits: discord.slice(2) }), `discord`);
        expect(recommendedPlace(pcOnly, undefined)).toBe(`device:pc`);
    });

});

describe(`the page's one accent`, () => {
    it(`goes to a strip that waits on the reader before any Install`, () => {
        const gpu = fit({ listing: `resolve`, place: `sandbox`, verdict: `blocked`, lift: { kind: `capability`, what: `gpu` } });
        const answers = state({ fits: [gpu, fit({ listing: `resolve`, place: `device:pc`, source: `device`, build: `windows` })] });
        const [sandbox, pc] = placeRows(answers, `resolve`);
        expect([rowAsks(sandbox!, gpu), rowAsks(pc!, pc!.fits[0])]).toEqual([true, false]);
        // Blocked with nothing to lift, or on a computer that takes no press: nothing to ask.
        expect(rowAsks(sandbox!, { ...gpu, lift: undefined })).toBe(false);
        expect(rowAsks({ ...sandbox!, place: { ...SANDBOX_INFO, block: `offline` } }, gpu)).toBe(false);
        expect(rowAsks({ ...pc!, job: job({ id: `1`, place: `device:pc`, phase: `waiting` }) }, pc!.fits[0])).toBe(true);
    });
});
