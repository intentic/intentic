import { matcher } from "../apps/nativeApps";
import type { RunScope } from "../runIndex";
import { byState, type RunBlock, type RunItem, type RunLane } from "../runLanes";

/* THE APPS OF THE READER'S OWN REPOSITORIES, ONCE EACH (2026-12-29, the owner: rows under a grid of icons did not read as
   one page). The lanes say what is on each place (runLanes.ts); an icon stands for the app, whichever places it is on or
   could be, so the lanes are turned about here: one app, its spots under it. Where it runs is said on its icon, and where
   to run it is chosen on its card (OwnAppCard.vue). Pure: lanes in, apps out. */

// One place an app is on, or could be started on.
export interface AppSpot {
    // SANDBOX, or the computer's id.
    readonly place: string;
    // Why the place takes no run now.
    readonly block: RunBlock | undefined;
    readonly item: RunItem;
    // Its file puts it here, or it is here already; else one more computer that could run it.
    readonly home: boolean;
}

export interface OwnApp {
    // Unique on the page, and the same whichever place it runs on.
    readonly key: string;
    // Its spots, the one its icon speaks for first.
    readonly spots: readonly [AppSpot, ...AppSpot[]];
}

const bySpot = (left: AppSpot, right: AppSpot): number => byState(left.item, right.item) || Number(right.home) - Number(left.home);
const byLead = (left: OwnApp, right: OwnApp): number => bySpot(left.spots[0], right.spots[0]);

const reordered = (app: OwnApp, [lead, ...others]: readonly AppSpot[]): OwnApp => (lead === undefined ? app : { key: app.key, spots: [lead, ...others] });
const urgentFirst = (app: OwnApp): OwnApp => reordered(app, app.spots.toSorted(bySpot));
// The spots `first` picks ahead of the rest, each part in the order it had.
const led = (app: OwnApp, first: (spot: AppSpot) => boolean): OwnApp =>
    reordered(app, [...app.spots.filter(first), ...app.spots.filter((spot) => !first(spot))]);

// Every app on the lanes, what fell over first, then what is on its way or up, then the rest in the order their files
// name them.
export const ownAppsOf = (lanes: readonly RunLane[]): OwnApp[] => {
    const apps = new Map<string, [AppSpot, ...AppSpot[]]>();
    for (const { place, block, active, idle, elsewhere } of lanes) {
        const put = (item: RunItem, home: boolean): void => {
            const spot = { place, block, item, home };
            // A program no file names is its one run, on this computer alone.
            const key = item.row === undefined ? `${place}/${item.key}` : item.key;
            const known = apps.get(key);
            if (known === undefined) {
                apps.set(key, [spot]);
            } else {
                known.push(spot);
            }
        };
        [...active, ...idle].forEach((item) => put(item, true));
        elsewhere.forEach((item) => put(item, false));
    }
    return [...apps].map(([key, spots]) => urgentFirst({ key, spots })).toSorted(byLead);
};

export const spotRuns = ({ item }: AppSpot): boolean => item.state === `running` || item.state === `unknown` || item.state === `starting`;
export const spotFailed = ({ item }: AppSpot): boolean => item.state === `failed`;
// At rest there, and so offered as a place to run it.
export const spotIdle = ({ item }: AppSpot): boolean => item.state === `idle`;

// The apps a scope of the index or a search leaves, each icon speaking for the spot that put it there: on a computer's own
// page an app says what it does on that computer, whatever it does on another.
export const ownIn = (apps: readonly OwnApp[], scope: RunScope, query: string): OwnApp[] => {
    if (query.trim() !== ``) {
        const says = matcher(query);
        return apps.filter(({ spots }) => spots.some(({ item: { row, run, repo } }) => says(row?.name, run?.name, row?.description, repo)));
    }
    const having = (first: (spot: AppSpot) => boolean): OwnApp[] => apps.filter(({ spots }) => spots.some(first)).map((app) => led(app, first)).toSorted(byLead);
    switch (scope.kind) {
        case `all`:
            return [...apps];
        case `running`:
            return having(spotRuns);
        case `needs`:
            return having(spotFailed);
        case `place`:
            return having(({ place }) => place === scope.place);
    }
};

/**
 * `now` in the places its apps had in `was`, what is new after them: an icon that moved under the pointer as its app
 * started would be a different app by the time it is pressed.
 */
export const inPlace = (was: readonly OwnApp[], now: readonly OwnApp[]): OwnApp[] => {
    const at = new Map(was.map(({ key }, index) => [key, index]));
    return now.toSorted((left, right) => (at.get(left.key) ?? was.length) - (at.get(right.key) ?? was.length));
};
