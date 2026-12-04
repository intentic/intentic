import { computed, type ComputedRef } from "vue";
import type { LocationQuery, LocationQueryRaw, RouteLocationRaw } from "vue-router";
import { useRoute } from "vue-router";
import { desktopApp } from "../../app/environments/desktop";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { HOME_PATH } from "../../lib/routes/firstScreens";
import { processAskedBy } from "../../models/processes/processAddress";
import { switchableSandboxes } from "../../models/sandbox/live/roster";
import { newSandbox, newSandboxPageShown } from "./newSandbox/newSandbox";

// INTENTIC OS'S DESKTOP (docs/architecture/os.md "The screen"): the system bar over the wallpaper and nothing else, no
// rail, no page, no chat (OsDesktop.vue, and the shell hides the rest: shell/ShellDesktop.vue). The rail stands only
// where something was gone into, This computer or a sandbox (2026-12-04, the owner: "left sidebar only should appear
// when I go into 'this computer' or some of sandboxes"). Home is the desktop before there is any sandbox to open, and
// Home marked as the desktop (`?desktop=1`) after: the bar's first press and Super+D move the screen to the desktop's
// own Space, where the app shows this address (its shell/spaces.rs `DESKTOP_PATH`). Only on that screen: in a browser,
// or in the app anywhere else, the address is Home's as it always was.

const OS_DESKTOP_QUERY = `desktop`;

/** The desktop's address, as the app's shell/spaces.rs `DESKTOP_PATH` writes it too. */
export const OS_DESKTOP_PATH = `${HOME_PATH}?${OS_DESKTOP_QUERY}=1`;

interface HomeRoute {
    readonly name?: unknown;
    readonly query: LocationQuery;
}

/** What the desktop is read from. */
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
 * Whether Home is the desktop: on Intentic OS's screen, and either marked as the desktop or with no sandbox to open, unless
 * it is showing a page of its own. A dialog over Home (Add a sandbox) leaves the desktop under it. Pure.
 */
export const osDesktopShown = ({ os, route, noSandbox, elsewhere }: DesktopReading): boolean =>
    os && route.name === `home` && !elsewhere && (noSandbox || route.query[OS_DESKTOP_QUERY] !== undefined);

/** `to` on Home, kept over the desktop: what the bar's + opens there, its dialog over the wallpaper. Pure. */
export const onDesktop = (path: string): RouteLocationRaw => {
    const url = new URL(path, `http://desktop.invalid`);
    const query: LocationQueryRaw = Object.fromEntries(url.searchParams);
    return { path: url.pathname, query: { ...query, [OS_DESKTOP_QUERY]: `1` } };
};

/** Whether Home is the desktop now, for the shell around it and the page it draws. */
export function useOsDesktop(): ComputedRef<boolean> {
    const route = useRoute();
    const sandbox = useSandbox();
    // Read once: the app says it is the screen before the page loads.
    const os = desktopApp()?.osShell === true;
    return computed(() =>
        osDesktopShown({
            os,
            route,
            noSandbox: switchableSandboxes(sandbox.sandboxes.value).length === 0,
            elsewhere: newSandboxPageShown(route, newSandbox.value) || processAskedBy(route) !== undefined,
        }),
    );
}
