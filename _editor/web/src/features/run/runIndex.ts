import { deviceOfPlace, SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { appPlaceOfLane, type DockItem, matcher } from "./apps/nativeApps";
import { byState, type RunBlock, type RunItem, type RunLane } from "./runLanes";
import { SANDBOX } from "./runRows";

/* THE APPS VIEW'S INDEX (2026-12-22): what the column beside the lanes names, and what each of its rows puts on the page.
   Pure: the lanes and their docks in, counts and the places to draw out.
   - The page opens on every place, and the index narrows it: what runs anywhere, what needs somebody, or one place. It
     is never a step before the page, and a later visit does not reopen on it: "is anything running?" answered for one
     computer alone would be wrong without saying so.
   - A row's number is how many apps are there, those waiting for a computer that is asleep included, and its point says the most urgent thing among them: red where
     something fell over, amber where an installer asks, green where something runs. No point is nothing running, so a
     computer that is merely online never looks like one that is busy. */

// One place with everything on it: its lane, and the programs installed there.
export interface RunPlace {
    readonly lane: RunLane;
    readonly dock: readonly DockItem[];
}

export type RunScope =
    { readonly kind: `all` } | { readonly kind: `running` } | { readonly kind: `needs` } | { readonly kind: `place`; readonly place: string };

// How the address spells a scope (`?show=`): a place as the apps contract names it, so the sandbox's lane key never
// reaches a link. Everything is the bare address.
export const showOf = (scope: RunScope): string | undefined => {
    if (scope.kind === `all`) {
        return undefined;
    }
    return scope.kind === `place` ? appPlaceOfLane(scope.place) : scope.kind;
};

export const scopeOf = (show: string | undefined): RunScope => {
    if (show === `running` || show === `needs`) {
        return { kind: show };
    }
    if (show === SANDBOX_PLACE) {
        return { kind: `place`, place: SANDBOX };
    }
    const device = show === undefined ? undefined : deviceOfPlace(show);
    return device === undefined ? { kind: `all` } : { kind: `place`, place: device };
};

const itemRuns = (item: RunItem): boolean => item.state === `running` || item.state === `unknown` || item.state === `starting`;
const itemNeeds = (item: RunItem): boolean => item.state === `failed`;
const asks = (item: DockItem): boolean => item.job?.phase === `waiting`;
const programNeeds = (item: DockItem): boolean => item.problem !== undefined || asks(item);

export type PointTone = `danger` | `warning` | `success`;

export interface Tally {
    readonly count: number;
    readonly tone: PointTone | undefined;
}

export const tallyOf = ({ lane, dock }: RunPlace): Tally => {
    const count = lane.active.length + lane.idle.length + dock.length;
    if (lane.active.some(itemNeeds) || dock.some((item) => item.problem !== undefined)) {
        return { count, tone: `danger` };
    }
    if (dock.some(asks)) {
        return { count, tone: `warning` };
    }
    return { count, tone: lane.active.some(itemRuns) || dock.some((item) => item.running) ? `success` : undefined };
};

const keep = (place: RunPlace, runs: (item: RunItem) => boolean, programs: (item: DockItem) => boolean): RunPlace => ({
    lane: { ...place.lane, active: place.lane.active.filter(runs), idle: [], elsewhere: [] },
    dock: place.dock.filter(programs),
});
const holds = ({ lane, dock }: RunPlace): boolean => lane.active.length + lane.idle.length + dock.length > 0;

// What the page draws. A search answers across every place, whatever the index stands on: typed words are a new question.
export const viewOf = (places: readonly RunPlace[], scope: RunScope, query: string): RunPlace[] => {
    if (query.trim() !== ``) {
        const says = matcher(query);
        // What a row says of itself: its name, its description, its repository.
        const item = ({ row, run, repo }: RunItem): boolean => says(row?.name, run?.name, row?.description, repo);
        return places
            .map(({ lane, dock }): RunPlace => ({
                lane: { ...lane, active: lane.active.filter(item), idle: lane.idle.filter(item), elsewhere: [] },
                dock: dock.filter((program) => says(program.name)),
            }))
            .filter(holds);
    }
    switch (scope.kind) {
        case `all`:
            return [...places];
        case `running`:
            return places.map((place) => keep(place, itemRuns, (program) => program.running)).filter(holds);
        case `needs`:
            return places.map((place) => keep(place, itemNeeds, programNeeds)).filter(holds);
        case `place`:
            return places.filter(({ lane }) => lane.place === scope.place);
    }
};

// One app of what is going on now, taken off its place's lane, with the place its row then has to name.
export interface NowItem {
    readonly place: string;
    readonly block: RunBlock | undefined;
    readonly item: RunItem;
}

// THE PAGE OF EVERY PLACE OPENS ON WHAT ITS TILE COUNTS (2026-12-28). The rail's badge (runBadge.ts) is the failures and the
// programs up on every lane, and one of them on the third computer down was under everything that could be started before
// it, with nothing at the top of the page to say so. So they lead it together, the most urgent first, and are on no lane
// under it: one row each. The sandbox with nothing left has no card; a computer like that is a line (isQuiet). A page of
// one place needs none of it, since what runs there already leads its lane.
export const nowFirst = (places: readonly RunPlace[]): { readonly now: readonly NowItem[]; readonly places: readonly RunPlace[] } => {
    if (places.length < 2) {
        return { now: [], places };
    }
    return {
        now: places
            .flatMap(({ lane }) => lane.active.map((item): NowItem => ({ place: lane.place, block: lane.block, item })))
            .toSorted((left, right) => byState(left.item, right.item)),
        places: places
            .map((place): RunPlace => ({ ...place, lane: { ...place.lane, active: [] } }))
            .filter((place) => place.lane.place !== SANDBOX || holds(place)),
    };
};

// How many apps a view lists: what its row in the index counts.
export const countOf = (places: readonly RunPlace[]): number => places.reduce((sum, place) => sum + tallyOf(place).count, 0);

// A computer with nothing to press beside the others: one line among those like it, rather than a card saying so. What
// waits for one that takes no run now is a count on that line, unless it runs from here and can be pressed all the same.
// One whose list could not be read is not one of them, since what runs there is unknown.
export const isQuiet = ({ lane, dock }: RunPlace): boolean =>
    lane.place !== SANDBOX &&
    lane.active.length + dock.length === 0 &&
    (lane.block === undefined ? lane.idle.length === 0 : lane.idle.every(({ row }) => row?.job !== true)) &&
    lane.listError === undefined;
