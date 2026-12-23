import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { type CapabilityCatalogEntry, instancesOf } from "@intentic/capability-catalog";
import { computed, type Ref, watch } from "vue";
import type { RouteLocationNormalizedLoaded, Router } from "vue-router";
import { here, type LinkQuery, page } from "../../lib/routes/links";
import { isDeviceConnection, machineNamed } from "./model/deviceConnections";

// The page's state is its URL: the open tile (`/capabilities/<entry>`), the connection whose row is open (`edit`), the
// new connection's row (`new`), the slice and filter (`category`, `q`), a machine arriving to be connected (`device`)
// and the setup walk (`setup`).
// Every move is one pure step from the URL as it stands; the composable reads the page's selection off it. Each step
// stays in the frame and the sandbox the URL names (lib/routes/links.ts `here`), so Home's frame keeps its rail.

// The walk's mark in the URL.
export const SETUP = `recommended`;
// The new connection's row, open at the top of the list: Add was pressed.
export const ADDING = `1`;

export type PageRoute = Pick<RouteLocationNormalizedLoaded, `meta` | `params` | `query`>;

export type PageMove =
    // Picking a tile, or walking on to the next one.
    | { readonly kind: `tile`; readonly entry: string }
    // Back to the slice the tile was picked from.
    | { readonly kind: `back` }
    // One of the open tile's connections opened in its row, or (``) every row closed.
    | { readonly kind: `edit`; readonly id: string }
    // The new connection's row opened at the top of the list.
    | { readonly kind: `add` }
    // One connection, a click away from its tile: from the Connected slice, or a machine's own row.
    | { readonly kind: `connection`; readonly entry: string; readonly connection: string }
    // The rail's slice or the filter's text.
    | { readonly kind: `filter`; readonly key: `category` | `q`; readonly value: string }
    // Into the walk at its first tile, and out of it once nothing is left.
    | { readonly kind: `walk`; readonly entry: string }
    | { readonly kind: `finish` }
    // A tile slug nothing answers to.
    | { readonly kind: `unknown` };

// Where a move lands, and whether it is a history stop: Back undoes opening a tile, not each keystroke.
export interface PageStep {
    readonly how: `push` | `replace`;
    readonly to: string;
}

// The query as a link carries it: one value a key, as every key of this page holds; a repeated or empty key says nothing.
const carried = (route: PageRoute): LinkQuery =>
    Object.fromEntries(Object.entries(route.query).map(([key, value]) => [key, [value].flat()[0] ?? undefined]));

// What survives leaving a tile: the slice and filter, not the row that is open, which means nothing elsewhere.
const elsewhere = (route: PageRoute): LinkQuery => ({ ...carried(route), edit: undefined, new: undefined });

// The page in the route's own frame and sandbox, a tile open or none.
const at = (route: PageRoute, entry: string | undefined, query: LinkQuery): string => here(page.capabilities(entry, { query }), route);

// The tile the URL has open, if any.
const openEntry = (route: PageRoute): string | undefined => [route.params[`entry`]].flat()[0];

type Moves = { readonly [K in PageMove["kind"]]: (route: PageRoute, move: Extract<PageMove, { kind: K }>) => PageStep };

// One entry per move; the query carries over (minus the open row) so Back lands on the same slice.
const MOVES: Moves = {
    tile: (route, { entry }) => ({ how: `push`, to: at(route, entry, elsewhere(route)) }),
    back: (route) => ({ how: `push`, to: at(route, undefined, elsewhere(route)) }),
    // Replaced, not pushed, so reload and Back land correctly: opening one row after another isn't a history stop. One
    // row is open at a time, so opening a connection closes the new one, and closing it lets an arriving machine go.
    edit: (route, { id }) => ({
        how: `replace`,
        to: at(route, openEntry(route), { ...carried(route), edit: id === `` ? undefined : id, new: undefined, device: undefined }),
    }),
    add: (route) => ({ how: `replace`, to: at(route, openEntry(route), { ...carried(route), edit: undefined, new: ADDING }) }),
    // A machine that only syncs has no connection to open: it lands on the tile's add form with its name carried over,
    // the step it is missing, and the switches stay a decision made there rather than something one click does.
    connection: (route, { entry, connection }) => ({
        how: `push`,
        to: at(route, entry, { ...elsewhere(route), ...(isDeviceConnection(connection) ? { device: machineNamed(connection) } : { edit: connection }) }),
    }),
    // Replaced: Back undoes opening a tile, not each keystroke.
    filter: (route, { key, value }) => ({
        how: `replace`,
        to: at(route, undefined, { ...elsewhere(route), [key]: value === `` ? undefined : value }),
    }),
    walk: (route, { entry }) => ({ how: `push`, to: at(route, entry, { ...elsewhere(route), setup: SETUP }) }),
    // Nothing left means the walk is over, back to the catalog it just populated.
    finish: (route) => ({ how: `push`, to: at(route, undefined, { ...elsewhere(route), setup: undefined }) }),
    unknown: (route) => ({ how: `replace`, to: at(route, undefined, elsewhere(route)) }),
};

// The table is keyed by the move's own kind, so the entry read always takes the move it is handed.
export const pageStep = (route: PageRoute, move: PageMove): PageStep =>
    (MOVES[move.kind] as (route: PageRoute, move: PageMove) => PageStep)(route, move);

export interface RouteHost {
    readonly route: PageRoute;
    readonly router: Pick<Router, `push` | `replace`>;
    readonly entries: Readonly<Ref<readonly CapabilityCatalogEntry[]>>;
    readonly capabilities: Readonly<Ref<readonly CapabilitySummary[]>>;
    // Whether /extensions has answered: a deep-linked connector tile is unknown until it delivers its contribution.
    readonly settled: Readonly<Ref<boolean>>;
    // Whether the connections have been read: until then an empty tile is one nobody knows about yet, not an empty one.
    readonly read?: Readonly<Ref<boolean>>;
    // The open tile's last connection was just taken away here: it says so rather than opening a new form by itself.
    readonly emptied?: Readonly<Ref<boolean>>;
}

export const useCapabilityRoute = ({ route, router, entries, capabilities, settled, read, emptied }: RouteHost) => {
    const move = (next: PageMove): void => {
        const step = pageStep(route, next);
        void (step.how === `push` ? router.push(step.to) : router.replace(step.to));
    };
    const queryText = (key: string): string => (typeof route.query[key] === `string` ? route.query[key] : ``);

    // An unknown or absent slug resolves to undefined.
    const selected = computed(() => entries.value.find((entry) => entry.id === route.params[`entry`]));
    const selectedInstances = computed(() => (selected.value === undefined ? [] : instancesOf(selected.value, capabilities.value)));
    // A singleton tile has no list: its one connection IS the tile, so it is always the one being edited.
    const soleInstance = computed(() => (selected.value?.singleton === true ? selectedInstances.value[0] : undefined));
    // The connection whose row is open; an unknown or stale `edit` id opens none rather than a blank edit.
    const editing = computed(() => soleInstance.value ?? selectedInstances.value.find((instance) => instance.id === queryText(`edit`)));
    const device = computed(() => queryText(`device`));
    // Nothing to list, and known to be so.
    const bare = computed(() => selectedInstances.value.length === 0 && read?.value !== false && emptied?.value !== true);
    // The new connection's row is open: Add was pressed, a machine arrived to be connected, or the tile has nothing yet
    // to list, where the new row is the whole page rather than one press away.
    const adding = computed(
        () => selected.value !== undefined && editing.value === undefined && (queryText(`new`) === ADDING || device.value !== `` || bare.value),
    );
    // Derived from the query, not mirrored into refs.
    const scope = computed<string>({ get: () => queryText(`category`), set: (value) => move({ kind: `filter`, key: `category`, value }) });
    const search = computed<string>({ get: () => queryText(`q`), set: (value) => move({ kind: `filter`, key: `q`, value }) });
    const walking = computed(() => route.query[`setup`] === SETUP);

    // An unknown tile slug resolves to no tile, so bounce to the grid, once extensions have settled.
    watch(
        [() => route.params[`entry`], settled],
        ([tile]) => {
            if (typeof tile === `string` && tile.length > 0 && settled.value && selected.value === undefined) {
                move({ kind: `unknown` });
            }
        },
        { immediate: true },
    );
    // The open row's connection is gone (removed here, in another window, or by an agent): its name goes from the address
    // with it, or a new connection given the same name would open as this one's settings the moment it is listed.
    watch(
        () => editing.value?.id,
        (now, before) => {
            if (now === undefined && before !== undefined && queryText(`edit`) === before) {
                move({ kind: `edit`, id: `` });
            }
        },
    );

    return {
        selected,
        selectedInstances,
        soleInstance,
        editing,
        adding,
        scope,
        search,
        device,
        walking,
        move,
        pick: (entry: CapabilityCatalogEntry): void => move({ kind: `tile`, entry: entry.id }),
        back: (): void => move({ kind: `back` }),
        openEdit: (id: string): void => move({ kind: `edit`, id }),
        stopEditing: (): void => move({ kind: `edit`, id: `` }),
        startAdding: (): void => move({ kind: `add` }),
        openConnection: (entry: string, connection: string): void => move({ kind: `connection`, entry, connection }),
    };
};
