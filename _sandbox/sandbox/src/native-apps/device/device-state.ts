import type { AppFit, AppJob, AppListing, AppPlaceInfo, AppSourceAnswer, InstalledApp } from "@intentic/sandbox-contract/schemas/native-apps";
import { deviceOfPlace } from "@intentic/sandbox-contract/schemas/native-apps";
import { appKey, defaultManagers, fitsOf, installedOf, jobOf } from "./device-apps-mapping.js";
import type { DeviceAppsContext } from "./device-context.js";
import { devicesSeen, placeOf } from "./device-places.js";
import { jobsOn, readFresh } from "./device-readings.js";

/* THE DEVICE SOURCE'S STATE READ AND FITS (2026-12-21). A state read starts a reading on every computer whose agent
   answers one and answers with the newest it has of each. It waits a moment only for a computer it has nothing of, or
   nothing since a press there: one that answers in three seconds otherwise held up the whole view, the sandbox's own apps
   included, for the 2.5 s it waits, on every read (p50 2.4 s, 2026-12-26). A computer that has never answered is left out,
   and the read fails only when none answered. Fits are made from the catalog the other sources described, by the
   package ids each computer's managers take. */

// Settles true when the work settles within `ms`, false when it does not; the work itself goes on.
const settlesWithin = async (work: Promise<unknown>, ms: number): Promise<boolean> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), ms);
    });
    try {
        return await Promise.race([
            work.then(
                () => true,
                () => true,
            ),
            late,
        ]);
    } finally {
        clearTimeout(timer);
    }
};

export const stateOf = async (context: DeviceAppsContext, places: readonly AppPlaceInfo[]): Promise<AppSourceAnswer> => {
    const { readings } = context;
    const wanted = new Set(places.map((place) => place.place));
    const readable = (await devicesSeen(context.services)).filter((one) => one.readable && wanted.has(placeOf(one).place));
    await Promise.all(
        readable.map(async (one) => {
            const known = readings.apps.has(one.id) && !readings.outdated.has(one.id);
            const read = readFresh(readings, one.id);
            if ((known || !(await settlesWithin(read, context.readWaitMs))) && readings.reading.get(one.id) === read) {
                readings.awaited.add(one.id);
            }
        }),
    );
    const installed: InstalledApp[] = [];
    const jobs: AppJob[] = [];
    const unread: string[] = [];
    for (const one of readable) {
        const apps = readings.apps.get(one.id);
        if (apps === undefined) {
            unread.push(readings.failures.get(one.id) ?? "");
            continue;
        }
        installed.push(...apps.apps.map((app) => installedOf(one, app, context.listings, context.problems.get(appKey(one.id, app.id)))));
        jobs.push(...jobsOn(readings, one.id).map((job) => jobOf(one.id, job, context.listings)));
    }
    // Said only when no computer answered: one that did still draws, and the one that did not is read again next time.
    const failed = unread.filter((failure) => failure !== "");
    if (failed.length > 0 && unread.length === readable.length) {
        throw new Error(failed.join(" "));
    }
    return { listings: [], fits: [], installed, jobs };
};

export const fitsFor = (context: DeviceAppsContext, given: readonly AppListing[], places: readonly AppPlaceInfo[]): AppFit[] => {
    context.listings = given;
    return places.flatMap((place) => {
        const device = deviceOfPlace(place.place);
        if (device === undefined) {
            return [];
        }
        return fitsOf(given, { id: device, os: place.os }, context.readings.apps.get(device)?.managers ?? defaultManagers(place.os));
    });
};
