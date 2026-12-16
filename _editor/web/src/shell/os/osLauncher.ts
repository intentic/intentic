import type { SandboxSummary } from "@intentic/api-contract";
import { errorMessage } from "@intentic/base/errors";
import type { ScreenApp, ScreenApps } from "@intentic/sandbox-contract/schemas/screen-apps";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef, shallowRef, type ShallowRef } from "vue";
import { sandboxScopeOf } from "../../client/sandbox/scope/useSandboxScope";
import { useNotifications } from "../../workbench/notifications/notifications";
import { operationKey, operationsUnder, runOperation } from "../../workbench/operations/operations";
import { openSandboxSpace } from "./osShell";

/* STARTING A SANDBOX'S OWN APPS ON THE SCREEN (2026-12-07): each daemon lists the graphical apps installed in it from their
   desktop entries and says whether its owner lets it draw (system.screenApps; the daemon's desktop/screen-apps.ts), and a
   press asks that daemon to start one through its `on-screen`. The dock (osDock.ts, OsDock.vue) is where they are
   pressed, for the one sandbox it holds (2026-12-08). Until then the bar's apps mark opened one launcher over every
   sandbox on this computer, which the dock replaced (docs/architecture/os.md "The screen"). */

/** A sandbox whose apps are asked for, as the bar draws it. */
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

/** One app a sandbox can show on the screen, with the sandbox it lives in. */
export interface LauncherApp {
    /** `<sandbox>/<app>`: the same app in two sandboxes is two tiles. */
    readonly key: string;
    readonly sandbox: LauncherSandbox;
    readonly app: ScreenApp;
}

// The routes are the owner's and a maintainer's (system.contract.ts screenApps): a sandbox shared at a lower tier would
// only refuse.
const MAY_LAUNCH = new Set<SandboxSummary[`tier`]>([`owner`, `maintainer`]);

/** Whether the reader may start a sandbox's apps at its tier. Pure. */
export const mayLaunch = (tier: SandboxSummary[`tier`]): boolean => MAY_LAUNCH.has(tier);

/** Where the screen goes after a start: the app's sandbox's Space, where its window opens, unless it is there already.
 *  Pure. */
export const spaceAfterLaunch = (sandbox: string, current: string | undefined): string | undefined => (sandbox === current ? undefined : sandbox);

/** The two calls, to a sandbox's own daemon. A preview or a test hands in its own. `url` is a web page a browser opens as
 *  a new tab (osLinks.ts). */
export interface LauncherCalls {
    readonly list: (sandbox: string) => Promise<ScreenApps>;
    readonly launch: (sandbox: string, app: string, url?: string) => Promise<{ readonly ok: true }>;
}

const daemonCalls: LauncherCalls = {
    list: (sandbox) => sandboxScopeOf(sandbox).rpc.system.screenApps(),
    launch: (sandbox, app, url) => sandboxScopeOf(sandbox).rpc.system.launchScreenApp(url === undefined ? { id: app } : { id: app, url }),
};

// A START OUTLIVES THE PRESS (2026-12-16): it is a ledger run, filed for the account rather than the sandbox on screen,
// since moving to another Space changes that sandbox while the daemon still starts the app. Whatever draws the dock
// meanwhile shows it starting, and a failure reaches the reader as a receipt wherever they are. Its end moves the screen
// to the app's Space only while the reader is still where they pressed; anywhere else it says the app started, with Show.
const LAUNCHES = `account/os/launch`;
/** One app's start, by its launcher key (`<sandbox>/<app>`). */
const OS_LAUNCH = operationKey<true>()((key: string) => `${LAUNCHES}/${key}`);

/** The start under way, by its launcher key, while one runs in any window. */
const startingNow = (): string | undefined =>
    operationsUnder<true>(LAUNCHES)
        .find((run) => run.state === `running`)
        ?.key.slice(LAUNCHES.length + 1);

/** Why the newest start did not happen, in the daemon's words; undefined once a later one went, or none failed. */
const lastFailure = (): string | undefined => {
    const newest = operationsUnder<true>(LAUNCHES).at(-1);
    return newest?.state === `failed` ? (newest.failure?.detail ?? newest.failure?.title) : undefined;
};

export interface OsLauncher {
    readonly readings: Readonly<ShallowRef<ReadonlyMap<string, LauncherReading>>>;
    /** The app being started, by its key, while its start is answered, in this window or another. */
    readonly starting: ComputedRef<string | undefined>;
    /** Why the last start did not happen, in the daemon's words. */
    readonly failure: ComputedRef<string | undefined>;
    /** Asks every sandbox again; what each said last stays shown until it answers. */
    readonly refresh: (sandboxes: readonly LauncherSandbox[]) => void;
    /** Asks one sandbox again, as `refresh` does, and answers what it said; rejects when it could not be asked. */
    readonly read: (sandbox: LauncherSandbox) => Promise<ScreenApps>;
    /** Opens a web page in one of a sandbox's apps, a browser, as a new tab (osLinks.ts); rejects saying why it did not. */
    readonly openUrl: (sandbox: string, app: string, url: string) => Promise<void>;
    /**
     * Starts one app; true once its sandbox has started it. `current` reads the sandbox whose Space is on screen (none on
     * the desktop), asked at the press and again at the end: the screen follows the app to its Space only if it has not
     * moved since, and is otherwise told the app started, with Show.
     */
    readonly launch: (entry: LauncherApp, current: () => string | undefined) => Promise<boolean>;
}

/** Each sandbox's answer, asked whenever the caller asks again, and the start under way. */
export function useOsLauncher(calls: LauncherCalls = daemonCalls, toSpace: (sandbox: string) => void = openSandboxSpace): OsLauncher {
    const readings = shallowRef<ReadonlyMap<string, LauncherReading>>(new Map());
    const starting = computed(startingNow);
    const failure = computed(lastFailure);
    const settle = (id: string, reading: LauncherReading): void => {
        readings.value = new Map(readings.value).set(id, reading);
    };
    const read = async (sandbox: LauncherSandbox): Promise<ScreenApps> => {
        if (readings.value.get(sandbox.id) === undefined) {
            settle(sandbox.id, { state: `asking` });
        }
        try {
            const answer = await calls.list(sandbox.id);
            settle(sandbox.id, { state: `answered`, answer });
            return answer;
        } catch (error) {
            settle(sandbox.id, { state: `failed`, message: errorMessage(error) });
            throw error;
        }
    };
    const refresh = (sandboxes: readonly LauncherSandbox[]): void => {
        for (const sandbox of sandboxes) {
            // allow(silent-catch): the sandbox's reading says it failed and why (read settles it), which the dock draws
            read(sandbox).catch(() => undefined);
        }
    };
    const openUrl = async (sandbox: string, app: string, url: string): Promise<void> => {
        await calls.launch(sandbox, app, url);
    };
    const launch = async (entry: LauncherApp, current: () => string | undefined): Promise<boolean> => {
        if (startingNow() !== undefined) {
            return false;
        }
        const from = current();
        const started = await runOperation(OS_LAUNCH(entry.key), {
            what: t(`shell.os.dock.starting`, { app: entry.app.name }),
            failed: (error) => ({ tone: `danger`, title: t(`shell.os.dock.startFailed`, { app: entry.app.name }), detail: errorMessage(error) }),
            // Its end is said below, where the reader is known; a failure is the ledger's receipt.
            quietWhen: () => true,
            task: async () => {
                await calls.launch(entry.sandbox.id, entry.app.id);
                return true as const;
            },
        });
        if (started.kind !== `ran` || started.run.state !== `done`) {
            return false;
        }
        const space = spaceAfterLaunch(entry.sandbox.id, from);
        const now = current();
        if (space === undefined || now === space) {
            return true;
        }
        if (now === from) {
            toSpace(space);
            return true;
        }
        useNotifications().queue({
            tone: `done`,
            title: t(`shell.os.dock.started`, { app: entry.app.name }),
            actions: [{ label: t(`shell.operations.show`), run: () => toSpace(space) }],
        });
        return true;
    };
    return { readings, starting, failure, refresh, read, openUrl, launch };
}
