import { flattenQuery, type ViewBadge } from "@intentic/extension-api";
import type { AppsState } from "@intentic/sandbox-contract/schemas/native-apps";
import { type IconName, useRemembered } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed, type Ref } from "vue";
import type { RouteLocationNormalizedLoaded, Router } from "vue-router";
import { blockWords, placeGlyph, placeName } from "./apps/appWords";
import { appPlaceOfLane, dockOf } from "./apps/nativeApps";
import { failedBadgeOf, goingBadgeOf, runBadgeOf } from "./runBadge";
import { isQuiet, nowFirst, type NowItem, pointOf, type PointTone, type RunPlace, type RunScope, scopeOf, showOf, viewOf } from "./runIndex";
import { narrowLane, type RunLane } from "./runLanes";

// THE APPS VIEW'S INDEX, wired: which part of the lanes the address asks for (`?show=`), the words typed to find an app,
// the rows of the column that narrows them (RunRail.vue) and the places the page draws for both (runIndex.ts).

// A row of the index.
export interface IndexEntry {
    // What the address spells for it; `` for everything.
    readonly key: string;
    readonly scope: RunScope;
    readonly label: string;
    readonly icon: IconName;
    // Its part of the tile's badge, and what the programs with a window say beside it.
    readonly badge?: ViewBadge | undefined;
    readonly point?: PointTone | undefined;
    // Why the place takes no run now; its row is dimmed then, and says so on hover.
    readonly blocked?: string | undefined;
}

// What the tile counted, at the top of the page: a heading named and numbered as its row in the index.
export interface LedGroup {
    readonly key: string;
    readonly label: string;
    readonly badge: ViewBadge | undefined;
    readonly items: readonly NowItem[];
}

// A program that is open says so only where no number does.
const pointBeside = (badge: ViewBadge | undefined, point: PointTone | undefined): PointTone | undefined => (badge !== undefined && point === `success` ? undefined : point);

interface IndexInput {
    readonly route: RouteLocationNormalizedLoaded;
    readonly router: Router;
    // Every lane of the open project, and those the picked repository leaves.
    readonly all: Ref<readonly RunLane[]>;
    readonly lanes: Ref<readonly RunLane[]>;
    readonly picked: Ref<string | undefined>;
    readonly state: Ref<AppsState | undefined>;
    // Whether the lanes are known yet: a place missing before then is not a place that is gone.
    readonly read: Ref<boolean>;
}

export function useRunIndex({ route, router, all, lanes, picked, state, read }: IndexInput) {
    const search = useRemembered(`apps.search`, ``, `filter`);
    const searching = computed(() => search.value.trim() !== ``);

    // A place that is gone (a computer unpaired) reads as everything, not as an empty page.
    const scope = computed<RunScope>(() => {
        const asked = scopeOf(flattenQuery(route.query)[`show`]);
        return asked.kind === `place` && read.value && !all.value.some((lane) => lane.place === asked.place) ? { kind: `all` } : asked;
    });
    const setScope = (next: RunScope): void => void router.push({ query: { ...route.query, show: showOf(next) } });

    const withDock = (lane: RunLane): RunPlace => ({ lane, dock: state.value === undefined ? [] : dockOf(state.value, appPlaceOfLane(lane.place)) });
    const drawn = computed(() => lanes.value.map(withDock));
    // Every place keeps its row whatever repository is picked, so a pick never moves the rows under the pointer.
    const indexed = computed(() => all.value.map((lane) => withDock(narrowLane(lane, picked.value))));

    // One place on the page by itself, unless words are being looked for: those are looked for everywhere.
    const alone = computed(() => scope.value.kind === `place` && !searching.value);
    // Which page that makes, for the lanes on it (RunLane.vue `on`).
    const page = computed(() => (alone.value ? `alone` : scope.value.kind === `all` && !searching.value ? `all` : `part`));
    const view = computed(() => viewOf(alone.value ? indexed.value : drawn.value, scope.value, search.value));
    // What is going on now leads the places it was taken from, except where the page already is one place, whose lane says
    // it, or an answer to a search.
    const led = computed(() => {
        const leads = !searching.value && scope.value.kind !== `place` && (scope.value.kind !== `all` || view.value.length > 1);
        return leads ? nowFirst(view.value, page.value === `all`) : { needs: [], running: [], places: view.value };
    });
    // On the page of everything, a computer with nothing to list is a line under the places that have something.
    const quiet = computed(() => (page.value === `all` ? led.value.places.filter(isQuiet).map(({ lane }) => lane) : []));
    const shown = computed(() => (page.value === `all` ? led.value.places.filter((place) => !isQuiet(place)) : led.value.places));

    const failed = computed(() => failedBadgeOf(lanes.value));
    const going = computed(() => goingBadgeOf(lanes.value));
    const groups = computed((): LedGroup[] =>
        [
            { key: `needs`, label: t(`run.view.needsAttention`), badge: failed.value, items: led.value.needs },
            { key: `running`, label: t(`run.view.running`), badge: going.value, items: led.value.running },
        ].filter(({ items }) => items.length > 0),
    );

    const needing = computed(() => viewOf(drawn.value, { kind: `needs` }, ``));
    const whole = computed((): IndexEntry[] => {
        const programs = pointOf({ dock: drawn.value.flatMap(({ dock }) => dock) });
        const open = drawn.value.some(({ dock }) => dock.some((program) => program.running));
        return [
            { key: ``, scope: { kind: `all` }, label: t(`run.view.allApps`), icon: `apps` },
            // Only while something does, or while the page stands on it.
            ...(needing.value.length > 0 || scope.value.kind === `needs`
                ? [
                      {
                          key: `needs`,
                          scope: { kind: `needs` },
                          label: t(`run.view.needsAttention`),
                          icon: `exclamation-circle`,
                          badge: failed.value,
                          point: programs === `success` ? undefined : programs,
                      } satisfies IndexEntry,
                  ]
                : []),
            {
                key: `running`,
                scope: { kind: `running` },
                label: t(`run.view.running`),
                icon: `play`,
                badge: going.value,
                point: pointBeside(going.value, open ? `success` : undefined),
            },
        ];
    });
    const places = computed(() =>
        indexed.value.map((place): IndexEntry => {
            const at: RunScope = { kind: `place`, place: place.lane.place };
            const badge = runBadgeOf([place.lane]);
            return {
                key: showOf(at) ?? ``,
                scope: at,
                label: placeName(place.lane.place),
                icon: placeGlyph(place.lane.place, state.value),
                blocked: place.lane.block === undefined ? undefined : blockWords(place.lane.block),
                badge,
                point: pointBeside(badge, pointOf(place)),
            };
        }),
    );

    // What a page with nothing on it says: nobody's app by those words, nothing running, nothing in trouble.
    const bare = computed(() => {
        if (view.value.length > 0 || !read.value) {
            return undefined;
        }
        if (searching.value) {
            return t(`run.view.noMatch`, { query: search.value.trim() });
        }
        if (scope.value.kind === `needs`) {
            return t(`run.view.nothingNeeds`);
        }
        return scope.value.kind === `running` ? t(`run.view.nothingRunning`) : undefined;
    });

    return { scope, setScope, search, page, groups, shown, quiet, bare, whole, places };
}
