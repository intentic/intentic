import { flattenQuery } from "@intentic/extension-api";
import { computed, type InjectionKey } from "vue";
import type { LocationQueryRaw, RouteLocationNormalizedLoaded, Router } from "vue-router";

// WHERE THE APPS VIEW IS, in its address: its lanes, Get apps in their place (`?get=apps`), or one app's page in the
// grid's place (`&app=<listing>`), with the place the catalog answers for (`&for=`) and its search (`&q=`). In the
// address so Back and Forward step between them and a link opens on one. A step up (an app's page to Get apps, Get apps
// to the lanes) goes back in history when that is where the reader came from, so Back never re-enters the page just
// left.

export type AppsScreen = { readonly kind: `lanes` } | { readonly kind: `catalog` } | { readonly kind: `app`; readonly listing: string };

const GET = `get`;
const CATALOG = `apps`;

export function useAppsRoute(route: RouteLocationNormalizedLoaded, router: Router) {
    const query = computed(() => flattenQuery(route.query));
    const screen = computed((): AppsScreen => {
        if (query.value[GET] !== CATALOG) {
            return { kind: `lanes` };
        }
        const listing = query.value[`app`];
        return listing === undefined || listing === `` ? { kind: `catalog` } : { kind: `app`, listing };
    });

    const pathOf = (next: LocationQueryRaw): string => router.resolve({ path: route.path, query: next }).fullPath;
    // Up a step: back through history when the reader came from exactly there, else a new entry.
    const up = (next: LocationQueryRaw): void => {
        if (router.options.history.state[`back`] === pathOf(next)) {
            router.back();
            return;
        }
        void router.push({ query: next });
    };
    const without = (...keys: readonly string[]): LocationQueryRaw => {
        const kept: LocationQueryRaw = {};
        for (const [key, value] of Object.entries(route.query)) {
            if (!keys.includes(key)) {
                kept[key] = value;
            }
        }
        return kept;
    };

    return {
        screen,
        // The place Get apps' tiles answer for; undefined is the first place, the sandbox.
        forPlace: computed(() => {
            const place = query.value[`for`];
            return place === undefined || place === `` ? undefined : place;
        }),
        search: computed({
            get: () => query.value[`q`] ?? ``,
            set: (words: string) => void router.replace({ query: { ...route.query, q: words === `` ? undefined : words } }),
        }),
        setFor: (place: string): void => void router.replace({ query: { ...route.query, for: place } }),
        // For the place the reader stands on, and on the words they looked for, when they came with either.
        openCatalog: (place?: string, words?: string): void =>
            void router.push({ query: { ...without(`app`), [GET]: CATALOG, for: place ?? route.query[`for`], q: words ?? route.query[`q`] } }),
        openApp: (listing: string, place?: string): void =>
            void router.push({ query: { ...route.query, [GET]: CATALOG, app: listing, for: place ?? route.query[`for`] } }),
        // From an app's page to Get apps, from Get apps to the lanes.
        back: (): void => up(screen.value.kind === `app` ? without(`app`) : without(GET, `app`, `q`, `for`)),
    };
}

export type AppsRoute = ReturnType<typeof useAppsRoute>;
export const APPS_ROUTE: InjectionKey<AppsRoute> = Symbol(`run.apps.route`);
