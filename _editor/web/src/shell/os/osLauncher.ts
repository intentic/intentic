import type { SandboxSummary } from "@intentic/api-contract";
import { errorMessage } from "@intentic/base/errors";
import type { ScreenApp, ScreenApps } from "@intentic/sandbox-contract/schemas/screen-apps";
import { shallowRef, type ShallowRef } from "vue";
import { seenOnThisComputer } from "../../client/endpoint/onThisComputer";
import { sandboxScopeOf } from "../../client/sandbox/scope/useSandboxScope";
import { arrangedSandboxes } from "../../models/home/sandboxOrder";
import { openSandboxSpace } from "./osShell";

/* THE LAUNCHER (2026-12-07): one list of the apps every sandbox on this computer may show on its screen, under the bar's
   apps mark (OsLauncher.vue), each marked with its sandbox. The apps live in the sandboxes: each daemon lists the
   desktop entries installed in it and says whether its owner lets it draw (system.screenApps; the daemon's
   desktop/screen-apps.ts), and a press asks that daemon to start one through its `on-screen`. The screen service puts
   a sandbox's window in its sandbox's Space (the app's shell/spaces.rs), so the screen goes there after the start, where
   the window is (docs/architecture/os.md "The screen").
   Only sandboxes on THIS computer are asked: one on another Intentic OS machine may be let draw on that one's screen,
   and its apps would open there. A sandbox counts as here once this browser has reached it on its loopback port
   (client/endpoint/onThisComputer.ts), which going into its Space does. */

/** A sandbox the launcher asks, as the bar draws it. */
export interface LauncherSandbox {
    readonly id: string;
    readonly name: string;
    readonly image: string | null;
}

/** What one sandbox answered, or that it has not yet, or could not. */
export type LauncherReading =
    | { readonly state: `asking` }
    | { readonly state: `failed`; readonly message: string }
    | { readonly state: `answered`; readonly answer: ScreenApps };

/** One app on the launcher, with the sandbox it lives in. */
export interface LauncherApp {
    /** `<sandbox>/<app>`: the same app in two sandboxes is two tiles. */
    readonly key: string;
    readonly sandbox: LauncherSandbox;
    readonly app: ScreenApp;
}

/** The launcher's whole picture: the tiles, and what to say when there are none. */
export interface LauncherView {
    readonly apps: readonly LauncherApp[];
    /** Some sandbox has not answered yet. */
    readonly asking: boolean;
    /** Why the list is empty: no sandbox here may draw, none of those has an app, or nothing matches the search. */
    readonly empty: `noneMayDraw` | `noApps` | `noMatch` | undefined;
}

// The routes are the owner's and a maintainer's (system.contract.ts screenApps): a sandbox shared at a lower tier would
// only refuse.
const MAY_LAUNCH = new Set<SandboxSummary[`tier`]>([`owner`, `maintainer`]);

/** The sandboxes the launcher asks, in the bar's order: the reader's to run, and on this computer. Pure. */
export const launcherSandboxes = (rows: readonly SandboxSummary[], here: (id: string) => boolean, order?: readonly string[]): LauncherSandbox[] =>
    arrangedSandboxes(rows, order)
        .filter((row) => MAY_LAUNCH.has(row.tier) && here(row.id))
        .map((row) => ({ id: row.id, name: row.name, image: row.image ?? null }));

// Folded for matching: case and accents do not decide whether "écran" finds "Ecran".
const folded = (text: string): string => text.normalize(`NFD`).replace(/\p{Diacritic}/gu, ``).toLocaleLowerCase();

/** Whether a tile answers the search: every word of it in the app's name, what it is, or its sandbox's name. Pure. */
export const launcherMatches = (entry: LauncherApp, query: string): boolean => {
    const words = folded(query).split(/\s+/).filter((word) => word !== ``);
    const haystack = folded(`${entry.app.name} ${entry.app.note ?? ``} ${entry.sandbox.name}`);
    return words.every((word) => haystack.includes(word));
};

/**
 * What the launcher shows: the apps of every sandbox that may draw, by name and then by sandbox in the bar's order, those
 * that answer the search; and when there is none, which empty it is. A sandbox that may not draw or did not answer adds
 * nothing. Pure.
 */
export const launcherView = (sandboxes: readonly LauncherSandbox[], readings: ReadonlyMap<string, LauncherReading>, query: string): LauncherView => {
    const asking = sandboxes.some((sandbox) => (readings.get(sandbox.id)?.state ?? `asking`) === `asking`);
    const drawing = sandboxes.flatMap((sandbox, rank) => {
        const reading = readings.get(sandbox.id);
        return reading?.state === `answered` && reading.answer.drawing ? [{ sandbox, rank, apps: reading.answer.apps }] : [];
    });
    const all = drawing
        .flatMap(({ sandbox, rank, apps }) => apps.map((app) => ({ entry: { key: `${sandbox.id}/${app.id}`, sandbox, app }, rank })))
        .toSorted((one, other) => one.entry.app.name.localeCompare(other.entry.app.name) || one.rank - other.rank)
        .map(({ entry }) => entry);
    const apps = all.filter((entry) => launcherMatches(entry, query));
    const empty = apps.length > 0 || asking ? undefined : drawing.length === 0 ? `noneMayDraw` : all.length === 0 ? `noApps` : `noMatch`;
    return { apps, asking, empty };
};

/** Where the screen goes after a start: the app's sandbox's Space, where its window opens, unless it is there already.
 *  Pure. */
export const spaceAfterLaunch = (sandbox: string, current: string | undefined): string | undefined => (sandbox === current ? undefined : sandbox);

/** The launcher's two calls, to a sandbox's own daemon. A preview or a test hands in its own. */
export interface LauncherCalls {
    readonly list: (sandbox: string) => Promise<ScreenApps>;
    readonly launch: (sandbox: string, app: string) => Promise<{ readonly ok: true }>;
}

const daemonCalls: LauncherCalls = {
    list: (sandbox) => sandboxScopeOf(sandbox).rpc.system.screenApps(),
    launch: (sandbox, app) => sandboxScopeOf(sandbox).rpc.system.launchScreenApp({ id: app }),
};

/** Whether this browser has reached the sandbox on its loopback port: on this computer. */
export const onThisComputer = (id: string): boolean => seenOnThisComputer(id);

export interface OsLauncher {
    readonly readings: Readonly<ShallowRef<ReadonlyMap<string, LauncherReading>>>;
    /** The app being started, by its key, while its start is answered. */
    readonly starting: Readonly<ShallowRef<string | undefined>>;
    /** Why the last start did not happen, in the daemon's words. */
    readonly failure: Readonly<ShallowRef<string | undefined>>;
    /** Asks every sandbox again; what each said last stays shown until it answers. */
    readonly refresh: (sandboxes: readonly LauncherSandbox[]) => void;
    /** Starts one app; true once its sandbox has started it, and the screen is on its Space. */
    readonly launch: (entry: LauncherApp, current: string | undefined) => Promise<boolean>;
}

/** The launcher's state: each sandbox's answer, asked each time the launcher opens, and the start under way. */
export function useOsLauncher(calls: LauncherCalls = daemonCalls, toSpace: (sandbox: string) => void = openSandboxSpace): OsLauncher {
    const readings = shallowRef<ReadonlyMap<string, LauncherReading>>(new Map());
    const starting = shallowRef<string | undefined>(undefined);
    const failure = shallowRef<string | undefined>(undefined);
    const settle = (id: string, reading: LauncherReading): void => {
        readings.value = new Map(readings.value).set(id, reading);
    };
    const refresh = (sandboxes: readonly LauncherSandbox[]): void => {
        failure.value = undefined;
        for (const sandbox of sandboxes) {
            if (readings.value.get(sandbox.id) === undefined) {
                settle(sandbox.id, { state: `asking` });
            }
            void calls.list(sandbox.id).then(
                (answer) => settle(sandbox.id, { state: `answered`, answer }),
                (error) => settle(sandbox.id, { state: `failed`, message: errorMessage(error) }),
            );
        }
    };
    const launch = async (entry: LauncherApp, current: string | undefined): Promise<boolean> => {
        if (starting.value !== undefined) {
            return false;
        }
        starting.value = entry.key;
        failure.value = undefined;
        try {
            await calls.launch(entry.sandbox.id, entry.app.id);
        } catch (error) {
            failure.value = errorMessage(error);
            return false;
        } finally {
            starting.value = undefined;
        }
        const space = spaceAfterLaunch(entry.sandbox.id, current);
        if (space !== undefined) {
            toSpace(space);
        }
        return true;
    };
    return { readings, starting, failure, refresh, launch };
}
