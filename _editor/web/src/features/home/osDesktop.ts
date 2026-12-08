import { computed, type ComputedRef } from "vue";
import type { LocationQuery, LocationQueryRaw, RouteLocationRaw, RouteParamsGeneric } from "vue-router";
import { useRoute } from "vue-router";
import { desktopApp } from "../../app/environments/desktop";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { HOME_PATH } from "../../lib/routes/firstScreens";
import { toHome } from "../../lib/routes/links";
import { processAskedBy } from "../../models/processes/processAddress";
import { switchableSandboxes } from "../../models/sandbox/live/roster";
import { newSandbox, newSandboxPageShown } from "./newSandbox/newSandbox";

// INTENTIC OS'S DESKTOP (docs/architecture/os.md "The screen"): the system bar over the wallpaper and nothing else, no
// rail, no page, no chat (OsDesktop.vue, and the shell hides the rest: shell/ShellDesktop.vue). The rail stands only
// where something was gone into, This computer or a sandbox (2026-12-04, the owner: "left sidebar only should appear
// when I go into 'this computer' or some of sandboxes"). Home is the desktop before there is any sandbox to open, and
// Home marked as the desktop (`?desktop=1`) after: the bar's top-right corner and Super+D move the screen to the desktop's own
// Space, where the app shows this address (its shell/spaces.rs `DESKTOP_PATH`).
// GOING INTO A SANDBOX OPENS NOTHING IN IT YET: its Space shows its rail over the same wallpaper, and the reader picks
// what to open from the rail (2026-12-04, the owner: a press on a sandbox "should not immediately show us any view").
// That is Home of the sandbox marked as the desktop (`/home/<sandbox>?desktop=1`), each Space's own desktop, where the
// app's press on a sandbox lands (router/shellGates.ts `openNamedSandbox`) and Home's bare address of the sandbox open
// goes (MasterHomeView.vue). Only from nowhere in a sandbox: pressed from a view of one, the press keeps that view of the
// sandbox pressed (2026-12-07, the owner: switching "should keep me on that view"; models/sandbox/sandboxScreen.ts
// `sameViewIn`). Only on that screen: in a browser, or in the app anywhere else, the address is Home's as it always was.

const OS_DESKTOP_QUERY = `desktop`;

/** The desktop's address, as the app's shell/spaces.rs `DESKTOP_PATH` writes it too. */
export const OS_DESKTOP_PATH = `${HOME_PATH}?${OS_DESKTOP_QUERY}=1`;

interface HomeRoute {
    readonly name?: unknown;
    readonly params: RouteParamsGeneric;
    readonly query: LocationQuery;
}

/** What Home is read from. */
export interface DesktopReading {
    /** This page is Intentic OS's screen. */
    readonly os: boolean;
    readonly route: HomeRoute;
    /** The account has no sandbox to open: signed out, or none yet. */
    readonly noSandbox: boolean;
    /** Home stands in for a page of its own instead: a new sandbox's progress, or a process's (a sign-in under way). */
    readonly elsewhere: boolean;
}

/**
 * What Home is on Intentic OS's screen: the desktop, the wallpaper alone (marked as the desktop, or with no sandbox to
 * open); a sandbox's Space with nothing opened in it, its rail over the wallpaper (marked, the sandbox named); or neither,
 * off that screen, off Home, or with Home showing a page of its own. A dialog over Home (Add a sandbox) leaves either
 * under it. Pure.
 */
export const osHomeShown = ({ os, route, noSandbox, elsewhere }: DesktopReading): `desktop` | `space` | undefined => {
    if (!os || route.name !== `home` || elsewhere) {
        return undefined;
    }
    if (noSandbox) {
        return `desktop`;
    }
    if (route.query[OS_DESKTOP_QUERY] === undefined) {
        return undefined;
    }
    return (route.params[`sandbox`]?.length ?? 0) > 0 ? `space` : `desktop`;
};

/** Whether Home is the desktop, the wallpaper with no rail. Pure. */
export const osDesktopShown = (reading: DesktopReading): boolean => osHomeShown(reading) === `desktop`;

/** A sandbox's Space with nothing opened in it, by the sandbox's id: Home of it, marked as the desktop. */
export const osSpacePath = (sandbox: string) => ({
    path: toHome(sandbox),
    query: { [OS_DESKTOP_QUERY]: `1` },
});

/** `to` on Home, kept over the desktop: what the bar's + opens there, its dialog over the wallpaper. Pure. */
export const onDesktop = (path: string): RouteLocationRaw => {
    const url = new URL(path, `http://desktop.invalid`);
    const query: LocationQueryRaw = Object.fromEntries(url.searchParams);
    return { path: url.pathname, query: { ...query, [OS_DESKTOP_QUERY]: `1` } };
};

/** Whether this page is Intentic OS's screen, as the app says before the page loads (shell/os/osShell.ts `osShell`). */
export const onOsScreen = (): boolean => desktopApp()?.osShell === true;

/** What Home is now on Intentic OS's screen (`osHomeShown`), for the shell around it, its bar and the page it draws. */
export function useOsHome(): ComputedRef<`desktop` | `space` | undefined> {
    const route = useRoute();
    const sandbox = useSandbox();
    // Read once: the app says it is the screen before the page loads.
    const os = onOsScreen();
    return computed(() =>
        osHomeShown({
            os,
            route,
            noSandbox: switchableSandboxes(sandbox.sandboxes.value).length === 0,
            elsewhere: newSandboxPageShown(route, newSandbox.value) || processAskedBy(route) !== undefined,
        }),
    );
}
