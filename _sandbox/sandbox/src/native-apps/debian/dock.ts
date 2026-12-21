import { AppRefusal } from "../source.js";
import { installedApps, runsApp, type HeldApp } from "./installed.js";
import type { CatalogApp } from "./linux-catalog.js";
import type { LinuxAppsSystem } from "./linux-system.js";
import type { ProcessInfo } from "./system.js";

/* THE SANDBOX'S DOCK AS THE SOURCE KEEPS IT (2026-12-21): every installed app read fresh (installed.ts), what the
   source remembers beside it (the process groups it started each app in, each app's last failed open), and the
   `running` watch: a window opening or closing on the desktop reads the process table again, and the view hears of it
   only when an app actually started or stopped. */

// How long the dock's `running` waits after a window change before reading the process table.
const WINDOWS_SETTLE_MS = 1_500;

interface RunningTest {
    readonly key: string;
    readonly program: string | undefined;
    readonly folder: string | undefined;
}

export interface Dock {
    readonly read: () => Promise<HeldApp[]>;
    // The installed app by its key, or refused as gone.
    readonly held: (key: string) => Promise<HeldApp>;
    // The key of the app an install made: the entry its listing names, else one its package put down.
    readonly keyAfter: (listing: CatalogApp | undefined, packageName: string) => Promise<string | undefined>;
    // Starts the `running` watch, once.
    readonly watch: () => void;
    // Each app's last failed open, by key.
    readonly problems: Map<string, string>;
    readonly launched: (key: string, group: number) => void;
    readonly exited: (key: string, group: number) => void;
    // Whether the process with this pid is the app (a window an app already running opened).
    readonly ownsWindow: (key: string, pid: number | undefined) => Promise<boolean>;
}

// Runs `recheck` once the desktop's windows have been still for WINDOWS_SETTLE_MS after a change.
const afterWindowsSettle = (onWindows: LinuxAppsSystem["onWindows"], recheck: () => Promise<void>): void => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    onWindows(() => {
        clearTimeout(timer);
        timer = setTimeout(
            () =>
                void recheck()
                    // allow(silent-catch): an unread process table leaves `running` as it was drawn; the next window change reads it again.
                    .catch(() => undefined),
            WINDOWS_SETTLE_MS,
        );
        timer.unref?.();
    });
};

export const createDock = (system: LinuxAppsSystem, catalog: readonly CatalogApp[]): Dock => {
    const launched = new Map<string, Set<number>>();
    const problems = new Map<string, string>();
    let lastRunning = new Set<string>();
    let lastTests: readonly RunningTest[] = [];
    let watching = false;

    const runningOf = (processes: readonly ProcessInfo[], test: RunningTest): boolean =>
        runsApp(processes, { program: test.program, folder: test.folder, groups: launched.get(test.key) ?? new Set() });

    const read = async (): Promise<HeldApp[]> => {
        const apps = await system.entries();
        const owners = await system.owners(apps.map((app) => app.file));
        const [packages, declared, sinceBirth, processes, drawing] = await Promise.all([
            system.packages([...owners.values()]),
            system.declarations.declared(),
            system.sinceBirth(),
            system.processes(),
            system.drawing(),
        ]);
        const programs = new Map(await Promise.all(apps.map(async (app) => [app.entry.id, await system.resolveProgram(app.entry.argv[0] ?? "")] as const)));
        const tests: RunningTest[] = [];
        const held = installedApps({
            apps,
            catalog,
            owners,
            packages,
            declared,
            sinceBirth,
            appImages: system.appImages,
            opens: drawing ? "screen" : "browsers",
            problems,
            running: ({ key, entry, appImage }) => {
                const test = { key, program: programs.get(entry.id), folder: appImage };
                tests.push(test);
                return runningOf(processes, test);
            },
        });
        lastTests = tests;
        lastRunning = new Set(held.filter((app) => app.app.running).map((app) => app.app.key));
        return held;
    };

    const recheck = async (): Promise<void> => {
        const processes = await system.processes();
        const now = new Set(lastTests.filter((test) => runningOf(processes, test)).map((test) => test.key));
        if (now.size !== lastRunning.size || [...now].some((key) => !lastRunning.has(key))) {
            lastRunning = now;
            system.publish();
        }
    };

    return {
        read,
        held: async (key) => {
            const app = (await read()).find((each) => each.app.key === key);
            if (app === undefined) {
                throw new AppRefusal("unknown", "That app is not installed in this sandbox any more.");
            }
            return app;
        },
        keyAfter: async (listing, packageName) => {
            const held = await read();
            const byListing = listing === undefined ? undefined : held.find((app) => app.app.listing === listing.id);
            return (byListing ?? held.find((app) => app.owner === packageName))?.app.key;
        },
        watch: () => {
            if (!watching) {
                watching = true;
                afterWindowsSettle(system.onWindows, recheck);
            }
        },
        problems,
        launched: (key, group) => {
            launched.set(key, new Set([...(launched.get(key) ?? []), group]));
        },
        exited: (key, group) => {
            launched.get(key)?.delete(group);
            system.publish();
        },
        ownsWindow: async (key, pid) => {
            const test = lastTests.find((each) => each.key === key);
            if (pid === undefined || test === undefined) {
                return false;
            }
            return runningOf((await system.processes()).filter((each) => each.pid === pid), test);
        },
    };
};
