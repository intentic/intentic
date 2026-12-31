import { errorMessage } from "@intentic/base/errors";
import {
    type AppFit,
    type AppKeyInput,
    type AppListing,
    type AppPlace,
    type AppPlaceInfo,
    type AppsState,
    type AppSourceAnswer,
    AppSourceAnswerSchema,
    type AppSourceStatus,
    SANDBOX_PLACE,
} from "@intentic/sandbox-contract/schemas/native-apps";
import type { Services } from "../composition.js";
import { opt } from "../opt.js";
import { linuxCatalog, listingOf } from "./debian/linux-catalog.js";
import { AppRefusal, type AppSource } from "./source.js";
import { debianSourceOf } from "./sources/debian-source.js";
import { createDeviceSource } from "./sources/device-source.js";
import { createExtensionSources } from "./sources/extension-sources.js";
import { createViewSources } from "./sources/view-sources.js";

// THE APPS VIEW'S ONE READ (GET /apps) AND WHERE EACH PRESS GOES (2026-12-21): every source is asked at once for what it
// offers and has, each with a deadline, and the answers are merged into one AppsState. A source that fails or is slow is
// named in `sources[].problem`, stands on its last answer, and the rest still draw: an open view reads again every moment
// while a job runs, so one read that failed must not take the catalog, the dock and the job itself off it. A press goes
// to the source its input names: a fit's `source`, an installed app's key prefix (`<source>:<id>`), a job's `source`, or
// for a file, the source that takes its type.

// How long one source may take to answer a state read before the view goes on without it.
const STATE_DEADLINE_MS = 8000;
// How long the device source may take to say which computers there are.
const PLACES_DEADLINE_MS = 4000;

const THIS_SANDBOX: AppPlaceInfo = { place: SANDBOX_PLACE, label: "Sandbox", os: "linux", online: true };

const within = async <T>(work: Promise<T>, ms: number, what: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} did not answer within ${Math.round(ms / 1000)} seconds.`)), ms);
    });
    try {
        return await Promise.race([work, deadline]);
    } finally {
        clearTimeout(timer);
    }
};

// One listing per id across sources: the first source's words, every source's builds and package ids.
export const mergeListings = (answers: readonly AppSourceAnswer[]): AppListing[] => {
    const byId = new Map<string, AppListing>();
    for (const listing of answers.flatMap((answer) => answer.listings)) {
        const known = byId.get(listing.id);
        byId.set(
            listing.id,
            known === undefined
                ? listing
                : {
                      ...known,
                      builds: [...new Set([...known.builds, ...listing.builds])],
                      packages: { ...listing.packages, ...known.packages },
                      publisher: known.publisher ?? listing.publisher,
                      homepage: known.homepage ?? listing.homepage,
                  },
        );
    }
    return [...byId.values()].toSorted((a, b) => a.name.localeCompare(b.name));
};

// A source's answer, kept to what it may speak for: its own fits, apps and jobs, in places that exist.
const ownedBy = (source: AppSource, answer: AppSourceAnswer, places: ReadonlySet<string>): AppSourceAnswer => ({
    listings: answer.listings,
    fits: answer.fits.filter((fit) => fit.source === source.id && places.has(fit.place)),
    installed: answer.installed.filter((app) => app.source === source.id && app.key.startsWith(`${source.id}:`) && places.has(app.place)),
    jobs: answer.jobs.filter((job) => job.source === source.id && places.has(job.place)),
});

const NOTHING: AppSourceAnswer = { listings: [], fits: [], installed: [], jobs: [] };

export interface NativeApps {
    state(): Promise<AppsState>;
    // Every listing the last read had, or before one the daemon's own catalog.
    listings(): readonly AppListing[];
    // The source a press goes to, by its id; refused when there is none by that id.
    source(id: string): Promise<AppSource>;
    // The source an installed app belongs to, by its key's prefix.
    sourceOfKey(input: AppKeyInput): Promise<AppSource>;
    // The source that installs this kind of file in `place`: the one that takes its ending here, the computers' own there.
    sourceOfFile(path: string, place: AppPlace): Promise<AppSource>;
}

export interface NativeAppsSources {
    readonly debian: AppSource;
    readonly device: AppSource;
    // Read on every call: extensions are installed, switched on and off while the daemon runs.
    readonly extensions: () => Promise<AppSource[]>;
}

const nativeAppsSources = (services: Services): NativeAppsSources => ({
    debian: debianSourceOf(services),
    device: createDeviceSource(services),
    extensions: async () => (await Promise.all([createExtensionSources(services), createViewSources(services)])).flat(),
});

export const createNativeApps = (sources: NativeAppsSources): NativeApps => {
    const all = async (): Promise<AppSource[]> => [
        sources.debian,
        sources.device,
        ...(await sources.extensions()).toSorted((a, b) => a.id.localeCompare(b.id)),
    ];

    const find = async (id: string): Promise<AppSource> => {
        const found = (await all()).find((source) => source.id === id);
        if (found === undefined) {
            throw new AppRefusal("unknown", `No app source called "${id}" is here. Its extension may be off or removed.`);
        }
        return found;
    };

    const placesOf = async (list: readonly AppSource[]): Promise<AppPlaceInfo[]> => {
        const more = await Promise.all(
            list.map(async (source) => {
                if (source.places === undefined) {
                    return [];
                }
                try {
                    return [...(await within(source.places(), PLACES_DEADLINE_MS, source.label))];
                } catch {
                    // no computers this time; the source's own state read names its problem
                    return [];
                }
            }),
        );
        return [THIS_SANDBOX, ...more.flat().filter((place) => place.place !== SANDBOX_PLACE)];
    };

    // Each source's last good answer and second-pass fits, by its id: what stands when a later read fails.
    const lastAnswers = new Map<string, AppSourceAnswer>();
    const lastFits = new Map<string, readonly AppFit[]>();
    let lastListings: readonly AppListing[] | undefined;

    return {
        state: async () => {
            const list = await all();
            const places = await placesOf(list);
            const known = new Set(places.map((place) => place.place));
            const answers = await Promise.all(
                list.map(async (source): Promise<{ answer: AppSourceAnswer; status: AppSourceStatus }> => {
                    const status: AppSourceStatus = { source: source.id, label: source.label, files: [...source.files], ...opt("fixJob", source.fixJob) };
                    const failed = (problem: string) => ({ answer: ownedBy(source, lastAnswers.get(source.id) ?? NOTHING, known), status: { ...status, problem } });
                    try {
                        const parsed = AppSourceAnswerSchema.safeParse(await within(source.state(places), STATE_DEADLINE_MS, source.label));
                        if (!parsed.success) {
                            return failed(`${source.label} answered something unreadable.`);
                        }
                        lastAnswers.set(source.id, parsed.data);
                        return { answer: ownedBy(source, parsed.data, known), status };
                    } catch (error) {
                        return failed(errorMessage(error));
                    }
                }),
            );
            const listings = mergeListings(answers.map(({ answer }) => answer));
            lastListings = listings;
            const listed = new Set(listings.map((listing) => listing.id));
            const second = await Promise.all(
                list.map(async (source, index) => {
                    if (source.fitsFor === undefined) {
                        return [];
                    }
                    if (answers[index]?.status.problem === undefined) {
                        try {
                            lastFits.set(source.id, await within(source.fitsFor(listings, places), STATE_DEADLINE_MS, source.label));
                        } catch {
                            // its first answer stands, with the fits it last made
                        }
                    }
                    return (lastFits.get(source.id) ?? []).filter((fit) => fit.source === source.id && known.has(fit.place));
                }),
            );
            return {
                places,
                listings,
                // A fit for a listing no source described has nothing to draw it with.
                fits: [...answers.flatMap(({ answer }) => answer.fits), ...second.flat()].filter((fit) => listed.has(fit.listing)),
                installed: answers.flatMap(({ answer }) => answer.installed),
                jobs: answers.flatMap(({ answer }) => answer.jobs),
                sources: answers.map(({ status }) => status),
            };
        },
        listings: () => lastListings ?? linuxCatalog().map(listingOf),
        source: find,
        sourceOfKey: async ({ key }) => find(key.slice(0, key.indexOf(":"))),
        sourceOfFile: async (path, place) => {
            if (place !== SANDBOX_PLACE) {
                return sources.device;
            }
            const dot = path.lastIndexOf(".");
            const type = dot === -1 ? "" : path.slice(dot).toLowerCase();
            const list = await all();
            const taker = list.find((source) => source.installFile !== undefined && source.files.includes(type));
            if (taker === undefined) {
                const taken = [...new Set(list.flatMap((source) => source.files))].toSorted();
                throw new AppRefusal("invalid", taken.length === 0 ? "Nothing here installs apps from a file." : `Only these kinds of file install here: ${taken.join(", ")}.`);
            }
            return taker;
        },
    };
};

// one per composed Services, collected with it.
const made = new WeakMap<Services, NativeApps>();

/** The daemon's apps, one for its routes and for what goes on with them at boot. */
export const nativeAppsOf = (services: Services): NativeApps => {
    const apps = made.get(services) ?? createNativeApps(nativeAppsSources(services));
    made.set(services, apps);
    return apps;
};
