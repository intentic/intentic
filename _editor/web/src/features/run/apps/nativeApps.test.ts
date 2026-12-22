import type { AppFit, AppJob, AppListing, AppPlaceInfo, AppsState, InstalledApp } from "@intentic/sandbox-contract/schemas/native-apps";
import { SANDBOX } from "../runRows";
import {
    acceptedFiles,
    appPlaceOfLane,
    checkedFit,
    dockOf,
    downloadSize,
    jobShare,
    opensFor,
    placeRows,
    placesWithApps,
    recommendedPlace,
    rowAsks,
    shelvesOf,
    tileAnswer,
} from "./nativeApps";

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

describe(`a lane's dock`, () => {
    it(`names the sandbox lane and a computer's lane as the contract names their places`, () => {
        expect([appPlaceOfLane(SANDBOX), appPlaceOfLane(`pc`)]).toEqual([`sandbox`, `device:pc`]);
    });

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

    it(`counts a place as docked while an install is on its way there`, () => {
        const places = placesWithApps(state({ jobs: [job({ id: `1`, place: `device:pc`, phase: `queued` }), job({ id: `2`, place: `device:mac`, phase: `failed` })] }));
        expect([...places]).toEqual([`device:pc`]);
        expect([...placesWithApps(undefined)]).toEqual([]);
    });

    it(`measures a download by its bytes, and nothing else`, () => {
        expect(jobShare(job({ id: `1`, place: `sandbox`, phase: `download`, progress: { done: 25, total: 100 } }))).toBe(0.25);
        expect(jobShare(job({ id: `1`, place: `sandbox`, phase: `download`, progress: { done: 25 } }))).toBeUndefined();
        expect(jobShare(job({ id: `1`, place: `sandbox`, phase: `install` }))).toBeUndefined();
    });
});

describe(`Get apps`, () => {
    it(`shelves listings in the contract's category order, each found by any of its words`, () => {
        const listings = [listing(`krita`, { category: `design`, summary: `Painting` }), listing(`discord`, { category: `chat` }), listing(`zim`, { category: `office`, publisher: `Zim team` })];
        expect(shelvesOf(listings, ``).map((shelf) => [shelf.category, shelf.listings.map((entry) => entry.id)])).toEqual([
            [`chat`, [`discord`]],
            [`office`, [`zim`]],
            [`design`, [`krita`]],
        ]);
        expect(shelvesOf(listings, `ZIM team`).flatMap((shelf) => shelf.listings.map((entry) => entry.id))).toEqual([`zim`]);
        expect(shelvesOf(listings, `nothing`)).toEqual([]);
    });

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

    it(`takes every file kind any source installs`, () => {
        const sources = [
            { source: `debian`, label: `Linux apps`, files: [`.deb`] },
            { source: `device`, label: `Your computers`, files: [`.msi`, `.exe`] },
            { source: `intentic.windows-apps`, label: `Windows apps`, files: [`.exe`, `.zip`] },
        ];
        expect(acceptedFiles(state({ sources }))).toEqual([`.deb`, `.exe`, `.msi`, `.zip`]);
    });
});

describe(`an app's page`, () => {
    const discord = [
        fit({ listing: `discord`, place: `sandbox`, recommended: false, source: `intentic.windows-apps`, build: `windows`, checked: { at: `2026-12-21`, on: `Wine 11` }, downloadBytes: 157 }),
        fit({ listing: `discord`, place: `sandbox`, downloadBytes: 98 }),
        fit({ listing: `discord`, place: `device:pc`, source: `device`, build: `windows`, how: `From winget`, downloadBytes: 120 }),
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

    it(`sizes the download asked about, and finds the run that set a verdict`, () => {
        const answers = state({ fits: discord });
        expect(downloadSize(answers, `discord`, `device:pc`)).toBe(120);
        expect(downloadSize(answers, `discord`, `sandbox`)).toBe(98);
        expect(downloadSize(answers, `discord`, undefined)).toBe(157);
        expect(checkedFit(answers, `discord`)?.build).toBe(`windows`);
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
