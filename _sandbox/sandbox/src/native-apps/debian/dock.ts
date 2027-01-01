import type { AppOpens } from "@intentic/sandbox-contract/schemas/native-apps";
import { AppRefusal } from "../source.js";
import { appProcesses, installedApps, runsApp, type AppProcessTest, type HeldApp } from "./installed.js";
import type { CatalogApp } from "./linux-catalog.js";
import type { LinuxAppsSystem } from "./linux-system.js";
import { knownProgram, type ProcessInfo } from "./system.js";

/* THE SANDBOX'S DOCK AS THE SOURCE KEEPS IT (2026-12-21): every installed app read fresh (installed.ts), what the
   source remembers beside it (the process groups it started each app in and where, each app's last failed open, the
   apps that would not start on the owner's screen), and the `running` watch: a window opening or closing on the desktop
   reads the process table again, and the view hears of it only when an app actually started or stopped. An app on the
   owner's screen has no window here, so its own process ending says it stopped. */

// How long the dock's `running` waits after a window change before reading the process table.
const WINDOWS_SETTLE_MS = 1_500;

interface RunningTest extends Omit<AppProcessTest, "groups"> {
    readonly key: string;
}

/** Where this source started an app: the sandbox's desktop, or the owner's screen. */
export type LaunchPlace = "desktop" | "screen";

export interface Dock {
    readonly read: () => Promise<HeldApp[]>;
    // The installed app by its key, or refused as gone.
    readonly held: (key: string) => Promise<HeldApp>;
    // The app an install made: the entry its listing names, else one its package put down.
    readonly madeBy: (listing: CatalogApp | undefined, packageName: string) => Promise<HeldApp | undefined>;
    // Starts the `running` watch, once.
    readonly watch: () => void;
    // Each app's last failed open, by key.
    readonly problems: Map<string, string>;
    readonly launched: (key: string, group: number, place: LaunchPlace) => void;
    readonly exited: (key: string, group: number) => void;
    // Whether the process with this pid is the app (a window an app already running opened).
    readonly ownsWindow: (key: string, pid: number | undefined) => Promise<boolean>;
    // The app's own processes in this table, by pid: what a quit ends, with everything they started.
    readonly pidsOf: (key: string, processes: readonly ProcessInfo[]) => readonly number[];
    // Apps that would not start on the owner's screen (one that speaks only X11, without the xwayland pack): their next
    // open goes to the sandbox desktop without trying again, for as long as this daemon runs.
    readonly desktopOnly: Set<string>;
}

// Runs `recheck` once the desktop's windows have been still for WINDOWS_SETTLE_MS after a change.
const afterWindowsSettle = (onWindows: LinuxAppsSystem["onWindows"], recheck: () => Promise<void>): void => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    onWindows(() => {
        clearTimeout(timer);
        timer = setTimeout(
            () =>
                void recheck()
                    // an unread process table leaves `running` as it was drawn; the next window change reads it again.
                    .catch(() => undefined),
            WINDOWS_SETTLE_MS,
        );
        timer.unref?.();
    });
};

// What an entry's command is known by in the process table, its links resolved.
const programPath = async (system: LinuxAppsSystem, argv: readonly string[]): Promise<string | undefined> => {
    const program = knownProgram(argv);
    return program === undefined ? undefined : system.resolveProgram(program);
};

export const createDock = (system: LinuxAppsSystem, catalog: readonly CatalogApp[], extras: () => readonly CatalogApp[] = () => []): Dock => {
    const launched = new Map<string, Map<number, LaunchPlace>>();
    const problems = new Map<string, string>();
    const desktopOnly = new Set<string>();
    let lastRunning = new Set<string>();
    let lastTests: readonly RunningTest[] = [];
    let watching = false;

    const testOf = (test: RunningTest): AppProcessTest => ({ program: test.program, folder: test.folder, groups: new Set(launched.get(test.key)?.keys()) });
    const runningOf = (processes: readonly ProcessInfo[], test: RunningTest): boolean => runsApp(processes, testOf(test));
    // Where a press opens it: the owner's screen while this sandbox draws there, but an app that will not start there, or
    // that runs on the sandbox desktop already (a second copy would be handed to that one, or refused by it).
    const opensOn = (drawing: boolean, key: string): AppOpens =>
        drawing && !desktopOnly.has(key) && ![...(launched.get(key)?.values() ?? [])].includes("desktop") ? "screen" : "browsers";

    const read = async (): Promise<HeldApp[]> => {
        const apps = await system.entries();
        const owners = await system.owners(apps.map((app) => app.file));
        const [packages, declared, sinceBirth, kept, processes, drawing] = await Promise.all([
            system.packages([...owners.values()]),
            system.declarations.declared(),
            system.sinceBirth(),
            system.kept.list(),
            system.processes(),
            system.drawing(),
        ]);
        const programs = new Map(await Promise.all(apps.map(async (app) => [app.entry.id, await programPath(system, app.entry.argv)] as const)));
        const tests: RunningTest[] = [];
        const more = extras();
        const held = installedApps({
            apps,
            catalog: more.length === 0 ? catalog : [...catalog, ...more],
            owners,
            packages,
            declared,
            sinceBirth,
            kept,
            appImages: system.appImages,
            opens: (key) => opensOn(drawing, key),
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
        madeBy: async (listing, packageName) => {
            const held = await read();
            const byListing = listing === undefined ? undefined : held.find((app) => app.app.listing === listing.id);
            return byListing ?? held.find((app) => app.owner === packageName);
        },
        watch: () => {
            if (!watching) {
                watching = true;
                afterWindowsSettle(system.onWindows, recheck);
            }
        },
        problems,
        desktopOnly,
        launched: (key, group, place) => {
            launched.set(key, new Map([...(launched.get(key) ?? []), [group, place]]));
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
        pidsOf: (key, processes) => {
            const test = lastTests.find((each) => each.key === key);
            return test === undefined ? [] : appProcesses(processes, testOf(test)).map((each) => each.pid);
        },
    };
};
