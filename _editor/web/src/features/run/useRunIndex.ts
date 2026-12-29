import { flattenQuery, type ViewBadge } from "@intentic/extension-api";
import type { AppsState } from "@intentic/sandbox-contract/schemas/native-apps";
import { type IconName, useRemembered } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed, type Ref } from "vue";
import type { RouteLocationNormalizedLoaded, Router } from "vue-router";
import { blockWords, placeGlyph, placeName } from "./apps/appWords";
import { appPlaceOfLane, dockOf } from "./apps/nativeApps";
import { ownAppsOf, ownIn } from "./own/ownApps";
import { failedBadgeOf, goingBadgeOf, runBadgeOf } from "./runBadge";
import { installedIn, pointOf, type PointTone, type RunPlace, type RunScope, scopeOf, showOf } from "./runIndex";
import { narrowLane, type RunLane } from "./runLanes";

// THE APPS VIEW'S INDEX, wired: which part of the page the address asks for (`?show=`), the words typed to find an app, the
// rows of the column that narrows it (RunRail.vue), and what both leave: the reader's own apps (own/ownApps.ts) and the
// programs installed in each place (runIndex.ts).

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

// A program that is open says so only where no number does.
const pointBeside = (badge: ViewBadge | undefined, point: PointTone | undefined): PointTone | undefined => (badge !== undefined && point === `success` ? undefined : point);

interface IndexInput {
    readonly route: RouteLocationNormalizedLoaded;
    readonly router: Router;
    // Every lane of the open project, and the repository they are narrowed to.
    readonly all: Ref<readonly RunLane[]>;
    readonly picked: Ref<string | undefined>;
    readonly state: Ref<AppsState | undefined>;
    // Whether the lanes are known yet: a place missing before then is not a place that is gone.
    readonly read: Ref<boolean>;
}

export function useRunIndex({ route, router, all, picked, state, read }: IndexInput) {
    const search = useRemembered(`apps.search`, ``, `filter`);
    const searching = computed(() => search.value.trim() !== ``);

    // A place that is gone (a computer unpaired) reads as everything, not as an empty page.
    const scope = computed<RunScope>(() => {
        const asked = scopeOf(flattenQuery(route.query)[`show`]);
        return asked.kind === `place` && read.value && !all.value.some((lane) => lane.place === asked.place) ? { kind: `all` } : asked;
    });
    const setScope = (next: RunScope): void => void router.push({ query: { ...route.query, show: showOf(next) } });

    // Every place keeps its row whatever repository is picked, so a pick never moves the rows under the pointer.
    const lanes = computed(() => all.value.map((lane) => narrowLane(lane, picked.value)));
    const drawn = computed(() =>
        lanes.value.map((lane): RunPlace => ({ lane, dock: state.value === undefined ? [] : dockOf(state.value, appPlaceOfLane(lane.place)) })),
    );

    // The place the page is about; words being looked for are looked for everywhere.
    const at = computed(() => (scope.value.kind === `place` && !searching.value ? scope.value.place : undefined));
    const every = computed(() => ownAppsOf(lanes.value));
    const own = computed(() => ownIn(every.value, scope.value, search.value));
    const installed = computed(() => installedIn(drawn.value, scope.value, search.value));
    // The lanes the page speaks for.
    const under = computed(() => (at.value === undefined ? lanes.value : lanes.value.filter((lane) => lane.place === at.value)));

    const failed = computed(() => failedBadgeOf(lanes.value));
    const going = computed(() => goingBadgeOf(lanes.value));
    // The number over the reader's own apps is the one its row in the index wears. A search's answer is a part of that.
    const badge = computed(() => {
        if (searching.value) {
            return undefined;
        }
        switch (scope.value.kind) {
            case `needs`:
                return failed.value;
            case `running`:
                return going.value;
            default:
                return runBadgeOf(under.value);
        }
    });

    const needing = computed(() => ownIn(every.value, { kind: `needs` }, ``).length + installedIn(drawn.value, { kind: `needs` }, ``).length > 0);
    const whole = computed((): IndexEntry[] => {
        const programs = pointOf({ dock: drawn.value.flatMap(({ dock }) => dock) });
        const open = drawn.value.some(({ dock }) => dock.some((program) => program.running));
        return [
            { key: ``, scope: { kind: `all` }, label: t(`run.view.allApps`), icon: `apps` },
            // Only while something does, or while the page stands on it.
            ...(needing.value || scope.value.kind === `needs`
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
        drawn.value.map((place): IndexEntry => {
            const itself: RunScope = { kind: `place`, place: place.lane.place };
            const chip = runBadgeOf([place.lane]);
            return {
                key: showOf(itself) ?? ``,
                scope: itself,
                label: placeName(place.lane.place),
                icon: placeGlyph(place.lane.place, state.value),
                blocked: place.lane.block === undefined ? undefined : blockWords(place.lane.block),
                badge: chip,
                point: pointBeside(chip, pointOf(place)),
            };
        }),
    );

    // What a page with nothing on it says: nobody's app by those words, nothing running, nothing in trouble, nothing here.
    const bare = computed(() => {
        if (own.value.length + installed.value.length > 0 || !read.value) {
            return undefined;
        }
        if (searching.value) {
            return t(`run.view.noMatch`, { query: search.value.trim() });
        }
        switch (scope.value.kind) {
            case `needs`:
                return t(`run.view.nothingNeeds`);
            case `running`:
                return t(`run.view.nothingRunning`);
            case `place`:
                return t(`run.view.nothingHere`);
            case `all`:
                return undefined;
        }
    });

    return { scope, setScope, search, at, own, every, installed, under, badge, bare, whole, places };
}
