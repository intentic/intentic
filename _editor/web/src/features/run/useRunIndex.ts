import { flattenQuery } from "@intentic/extension-api";
import type { AppsState } from "@intentic/sandbox-contract/schemas/native-apps";
import { type IconName, useRemembered } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed, type Ref } from "vue";
import type { RouteLocationNormalizedLoaded, Router } from "vue-router";
import { blockWords, placeGlyph, placeName } from "./apps/appWords";
import { appPlaceOfLane, dockOf } from "./apps/nativeApps";
import { countOf, isQuiet, nowFirst, type RunPlace, type RunScope, scopeOf, showOf, type Tally, tallyOf, viewOf } from "./runIndex";
import { narrowLane, type RunLane } from "./runLanes";

// THE APPS VIEW'S INDEX, wired: which part of the lanes the address asks for (`?show=`), the words typed to find an app,
// the rows of the column that narrows them (RunRail.vue) and the places the page draws for both (runIndex.ts).

// A row of the index.
export interface IndexEntry extends Tally {
    // What the address spells for it; `` for everything.
    readonly key: string;
    readonly scope: RunScope;
    readonly label: string;
    readonly icon: IconName;
    // Why the place takes no run now; its row is dimmed then, and says so on hover.
    readonly blocked?: string | undefined;
}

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
    // On the page of everything, what is going on now leads the places it was taken from.
    const led = computed(() => (page.value === `all` ? nowFirst(view.value) : { now: [], places: view.value }));
    const now = computed(() => led.value.now);
    // There, a computer with nothing to list is a line under the places that have something.
    const quiet = computed(() => (page.value === `all` ? led.value.places.filter(isQuiet).map(({ lane }) => lane) : []));
    const shown = computed(() => (page.value === `all` ? led.value.places.filter((place) => !isQuiet(place)) : led.value.places));

    const running = computed(() => countOf(viewOf(drawn.value, { kind: `running` }, ``)));
    const needing = computed(() => viewOf(drawn.value, { kind: `needs` }, ``));

    const whole = computed((): IndexEntry[] => {
        const entries: IndexEntry[] = [
            { key: ``, scope: { kind: `all` }, label: t(`run.view.allApps`), icon: `apps`, count: countOf(drawn.value), tone: undefined },
            {
                key: `running`,
                scope: { kind: `running` },
                label: t(`run.view.running`),
                icon: `play`,
                count: running.value,
                tone: running.value > 0 ? `success` : undefined,
            },
        ];
        // Only while something does, or while the page stands on it.
        if (needing.value.length > 0 || scope.value.kind === `needs`) {
            const tones = needing.value.map((place) => tallyOf(place).tone);
            entries.push({
                key: `needs`,
                scope: { kind: `needs` },
                label: t(`run.view.needsAttention`),
                icon: `exclamation-circle`,
                count: countOf(needing.value),
                tone: tones.includes(`danger`) ? `danger` : tones.length > 0 ? `warning` : undefined,
            });
        }
        return entries;
    });
    const places = computed(() =>
        indexed.value.map((place): IndexEntry => {
            const at: RunScope = { kind: `place`, place: place.lane.place };
            return {
                key: showOf(at) ?? ``,
                scope: at,
                label: placeName(place.lane.place),
                icon: placeGlyph(place.lane.place, state.value),
                blocked: place.lane.block === undefined ? undefined : blockWords(place.lane.block),
                ...tallyOf(place),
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

    return { scope, setScope, search, page, now, shown, quiet, bare, running, whole, places };
}
