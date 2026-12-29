import { deviceOfPlace, SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { appPlaceOfLane, type DockItem, matcher } from "./apps/nativeApps";
import type { RunLane } from "./runLanes";
import { SANDBOX } from "./runRows";

/* THE APPS VIEW'S INDEX (2026-12-22): what the column beside the page names, and which of the programs installed in each place
   its rows put there (which of the reader's own apps, own/ownApps.ts). Pure: the lanes and their docks in, places out.
   - The page opens on every place, and the index narrows it: what runs anywhere, what needs somebody, or one place. It
     is never a step before the page, and a later visit does not reopen on it: "is anything running?" answered for one
     computer alone would be wrong without saying so.
   - A row's number is the rail tile's own (runBadge.ts), for its part of the lanes: what fell over, else what runs. How many
     apps are there was the number until 2026-12-28, and "25" led nobody anywhere while the tile's "1" was nowhere on the page.
   - A row's point is about the programs with a window, which the tile does not count: red where one's last open or install
     failed, amber where an installer asks, green where one is open and nothing on the row says a number. No mark is nothing
     going on, so a computer that is merely online never looks like one that is busy. */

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

const asks = (item: DockItem): boolean => item.job?.phase === `waiting`;
const programNeeds = (item: DockItem): boolean => item.problem !== undefined || asks(item);

export type PointTone = `danger` | `warning` | `success`;

// The most urgent thing the programs of a place say.
export const pointOf = ({ dock }: Pick<RunPlace, `dock`>): PointTone | undefined => {
    if (dock.some((item) => item.problem !== undefined)) {
        return `danger`;
    }
    if (dock.some(asks)) {
        return `warning`;
    }
    return dock.some((item) => item.running) ? `success` : undefined;
};

// The programs a scope or a search leaves in each place, the places with none dropped. A search answers across every place,
// whatever the index stands on: typed words are a new question.
export const installedIn = (places: readonly RunPlace[], scope: RunScope, query: string): RunPlace[] => {
    const having = (shown: (program: DockItem) => boolean): RunPlace[] =>
        places.map(({ lane, dock }): RunPlace => ({ lane, dock: dock.filter(shown) })).filter(({ dock }) => dock.length > 0);
    if (query.trim() !== ``) {
        const says = matcher(query);
        return having((program) => says(program.name));
    }
    switch (scope.kind) {
        case `all`:
            return having(() => true);
        case `running`:
            return having((program) => program.running);
        case `needs`:
            return having(programNeeds);
        case `place`:
            return having(() => true).filter(({ lane }) => lane.place === scope.place);
    }
};
