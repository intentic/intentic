import {
    type AppCategory,
    AppCategorySchema,
    type AppFit,
    type AppJob,
    type AppJobPhase,
    type AppListing,
    type AppMark,
    type AppOpens,
    type AppPlace,
    type AppPlaceInfo,
    type AppsState,
    devicePlace,
    type InstalledApp,
    SANDBOX_PLACE,
} from "@intentic/sandbox-contract/schemas/native-apps";
import { WINDOWS_APPS_LISTING } from "../../../workbench/views/listedViews";
import { SANDBOX } from "../runRows";

/* THE APPS VIEW'S PROGRAMS WITH A WINDOW, read: one GET /apps answer (AppsState) made into what each part of the view
   draws. Pure, so every rule here is a test, not a screenshot.
   - A place's dock (AppDock.vue): the apps installed there, and the installs on their way.
   - Get apps: the catalog's shelves, and how each listing would run in the place the tiles answer for.
   - An app's page: one row per place, with the ways it could run there, what is installed, and the job going there. */

// A lane's place (runLanes.ts: SANDBOX or a computer's id) as the apps contract names it.
export const appPlaceOfLane = (lane: string): AppPlace => (lane === SANDBOX ? SANDBOX_PLACE : devicePlace(lane));

// An install or a removal still under way: what greys a dock icon and gives a place's row its progress or its question.
const LIVE: ReadonlySet<AppJobPhase> = new Set<AppJobPhase>([`queued`, `download`, `setup`, `install`, `waiting`]);
export const jobLive = (job: AppJob): boolean => LIVE.has(job.phase);

// How far a job has come, 0 to 1, where it counts: bytes while it downloads. Undefined draws a bar with no end.
export const jobShare = (job: AppJob): number | undefined => {
    const total = job.progress?.total;
    if (job.phase !== `download` || total === undefined || job.progress === undefined) {
        return undefined;
    }
    return Math.min(1, job.progress.done / total);
};

/* ---- The dock -------------------------------------------------------------------------------------------------- */

export interface DockItem {
    // The installed app's key, or `job:<source>:<id>` for an install that has not made one yet.
    readonly key: string;
    readonly name: string;
    readonly mark: AppMark;
    readonly listing: string | undefined;
    readonly app: InstalledApp | undefined;
    // An install on its way to the dock, a removal on its way off it, or an install that failed and is still said.
    readonly job: AppJob | undefined;
    readonly running: boolean;
    // Why its last open, or its install, failed: the dock marks it.
    readonly problem: string | undefined;
}

// A place's apps as its dock draws them: what is installed there in the sources' order, then the installs on
// their way (a pending one greyed, with its ring), then those that failed (marked) until their source lets them go.
export const dockOf = (state: AppsState, place: AppPlace): DockItem[] => {
    const jobs = state.jobs.filter((job) => job.place === place);
    const installed = state.installed
        .filter((app) => app.place === place)
        .map((app): DockItem => {
            const job = jobs.find((one) => one.key === app.key && jobLive(one));
            // An app whose installer is still open can be listed already, and one whose installer was closed still is: by its
            // folder's name, with nothing to open. It goes by what was being installed, and nothing is wrong until that is over.
            const install = jobs.find((one) => one.key === app.key && one.op === `install` && (jobLive(one) || one.phase === `failed`));
            const { name, mark } = install ?? app;
            const problem = install !== undefined && install === job ? undefined : (install?.error ?? app.problem);
            return { key: app.key, name, mark, listing: app.listing, app, job, running: app.running, problem };
        });
    const there = new Set(installed.map((item) => item.key));
    const coming = jobs
        .filter((job) => job.op === `install` && (jobLive(job) || job.phase === `failed`) && (job.key === undefined || !there.has(job.key)))
        .map(
            (job): DockItem => ({
                key: `job:${job.source}:${job.id}`,
                name: job.name,
                mark: job.mark,
                listing: job.listing,
                app: undefined,
                job,
                running: false,
                problem: job.phase === `failed` ? (job.error ?? ``) : undefined,
            }),
        );
    return [...installed, ...coming];
};

// Where pressing an app opens it for this reader. A window on the screen of the computer the sandbox runs on is for
// someone at that computer; anyone else has its Browsers tab.
export const opensFor = (app: InstalledApp, atItsComputer: boolean): AppOpens => (app.opens === `screen` && !atItsComputer ? `browsers` : app.opens);

// The places that have something in their dock, for the lanes: a computer with apps installed is a lane even when
// nothing a repository declares runs there.
export const placesWithApps = (state: AppsState | undefined): ReadonlySet<AppPlace> =>
    new Set(state === undefined ? [] : [...state.installed.map((app) => app.place), ...state.jobs.filter((job) => job.op === `install` && jobLive(job)).map((job) => job.place)]);

/* ---- Get apps -------------------------------------------------------------------------------------------------- */

// The ways a listing would run in one place, the source's pick first.
const fitsFor = (state: AppsState, listing: string, place: AppPlace): AppFit[] =>
    state.fits.filter((fit) => fit.listing === listing && fit.place === place).toSorted((left, right) => Number(right.recommended) - Number(left.recommended));

// What a tile says for one place, beside its name: the way it would run, or why it cannot.
export type TileAnswer =
    // No source offers it there: `build` says whether a build for the place's OS exists at all.
    | { readonly kind: `none`; readonly build: boolean }
    | { readonly kind: `blocked`; readonly fit: AppFit }
    // It would run: a Windows build on Linux runs in Wine (its glyph), and a run with issues carries their note.
    | { readonly kind: `runs`; readonly fit: AppFit; readonly foreign: boolean; readonly issues: boolean };

// A tile answers with the first way that can run, else the first way at all.
export const tileAnswer = (state: AppsState, listing: AppListing, place: AppPlaceInfo): TileAnswer => {
    const fits = fitsFor(state, listing.id, place.place);
    const fit = fits.find((candidate) => candidate.verdict !== `blocked`) ?? fits[0];
    if (fit === undefined) {
        return { kind: `none`, build: listing.builds.includes(place.os) };
    }
    if (fit.verdict === `blocked`) {
        return { kind: `blocked`, fit };
    }
    return { kind: `runs`, fit, foreign: fit.build !== place.os, issues: fit.verdict === `issues` };
};

export interface Shelf {
    readonly category: AppCategory;
    readonly listings: readonly AppListing[];
}

// Whether what something says of itself holds every word of a search, in any order.
export const matcher = (query: string): ((...said: readonly (string | undefined)[]) => boolean) => {
    const words = query
        .toLocaleLowerCase()
        .split(/\s+/u)
        .filter((word) => word !== ``);
    return (...said) => {
        const text = said.join(` `).toLocaleLowerCase();
        return words.every((word) => text.includes(word));
    };
};

// The catalog's shelves, in the contract's category order, each in the order its sources gave; empty ones dropped.
export const shelvesOf = (listings: readonly AppListing[], query: string): Shelf[] => {
    const says = matcher(query);
    const found = listings.filter(({ name, summary, publisher, id }) => says(name, summary, publisher, id));
    return AppCategorySchema.options
        .map((category): Shelf => ({ category, listings: found.filter((listing) => listing.category === category) }))
        .filter((shelf) => shelf.listings.length > 0);
};

// Whether a place could run Windows builds and nothing here offers them: this sandbox, before the Windows apps extension
// is added to it (its source is the extension's own id).
export const lacksWindows = (state: AppsState, place: AppPlace | undefined): boolean =>
    place === SANDBOX_PLACE && !state.sources.some((source) => source.source === WINDOWS_APPS_LISTING);

// The file types "Install from a file…" takes: every kind some source installs.
export const acceptedFiles = (state: AppsState | undefined): readonly string[] => [...new Set((state?.sources ?? []).flatMap((source) => source.files))].toSorted();

/* ---- An app's page --------------------------------------------------------------------------------------------- */

export interface PlaceRow {
    readonly place: AppPlaceInfo;
    // The ways it would run here, the source's pick first.
    readonly fits: readonly AppFit[];
    readonly installed: InstalledApp | undefined;
    // The newest job on it here that still says something: one going, or one that failed.
    readonly job: AppJob | undefined;
}

const newest = (left: AppJob, right: AppJob): number => right.updatedAt.localeCompare(left.updatedAt);

export const placeRows = (state: AppsState, listing: string): PlaceRow[] =>
    state.places.map((place): PlaceRow => {
        const jobs = state.jobs.filter((job) => job.listing === listing && job.place === place.place).toSorted(newest);
        return {
            place,
            fits: fitsFor(state, listing, place.place),
            installed: state.installed.find((app) => app.listing === listing && app.place === place.place),
            job: jobs.find(jobLive) ?? jobs.find((job) => job.phase === `failed`),
        };
    });

// Whether Install can be pressed on a row now: the place takes presses, nothing is installed or going there, and some
// way of running it is not blocked.
const installable = (row: PlaceRow): boolean =>
    row.place.block === undefined &&
    row.installed === undefined &&
    (row.job === undefined || !jobLive(row.job)) &&
    row.fits.some((fit) => fit.verdict !== `blocked`);

// Whether a row's press is Open now: installed on a place that takes presses, with nothing going there.
const openable = (row: PlaceRow): boolean =>
    row.place.block === undefined && row.installed !== undefined && (row.job === undefined || !jobLive(row.job));

// The row whose press is the page's one accent (Install, or Open once it is there): the place Get apps was answering
// for, when it takes either; else the first that does, the sandbox before the computers.
export const recommendedPlace = (rows: readonly PlaceRow[], wanted: AppPlace | undefined): AppPlace | undefined => {
    const usable = (row: PlaceRow): boolean => installable(row) || openable(row);
    return (rows.find((row) => row.place.place === wanted && usable(row)) ?? rows.find(usable))?.place.place;
};

// Whether a place's row holds a strip that waits on the reader (an installer's question, a failed install, an app whose
// open failed, a block one press lifts), shown with the way `fit` the row shows. Its press is then the page's one accent,
// and no Install takes it.
export const rowAsks = (row: PlaceRow, fit: AppFit | undefined): boolean =>
    row.job?.phase === `waiting` ||
    row.job?.phase === `failed` ||
    row.installed?.problem !== undefined ||
    (fit?.verdict === `blocked` && fit.lift !== undefined && row.place.block === undefined);

// The size a listing is drawn with on its page: its download in the place asked about, else in any place.
export const downloadSize = (state: AppsState, listing: string, place: AppPlace | undefined): number | undefined => {
    const sized = (fit: AppFit): boolean => fit.listing === listing && fit.downloadBytes !== undefined;
    return (state.fits.find((fit) => sized(fit) && fit.place === place && fit.recommended) ?? state.fits.find(sized))?.downloadBytes;
};

// The run that set a fit's verdict, for "Checked in a sandbox": the sandbox's pick with a record, else any fit with one.
export const checkedFit = (state: AppsState, listing: string): AppFit | undefined => {
    const recorded = (fit: AppFit): boolean => fit.checked !== undefined || fit.shots.length > 0;
    return fitsFor(state, listing, SANDBOX_PLACE).find(recorded) ?? state.fits.find((fit) => fit.listing === listing && recorded(fit));
};
