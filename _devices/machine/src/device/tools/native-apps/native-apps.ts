import type {
    DeviceAppJob,
    DeviceAppJobRead,
    DeviceAppManager,
    DeviceApps,
    InstallAppArgs,
} from "@intentic/sandbox-contract/schemas/device-apps";
import type { AppOs } from "@intentic/sandbox-contract/schemas/native-apps";
import type { CancelAnswer } from "@intentic/base/job-queue";
import { deviceAppOf, isRunning, NOTHING_RUNNING, onPath, type PlatformApp, type RunningPrograms } from "./app-reading.js";
import { type AppJobs, createAppJobs, type StepRunner } from "./app-jobs.js";
import { type AppLedger, fileLedger, type Remembered } from "./app-ledger.js";
import { launchLinuxApp, readLinuxApps, readLinuxRunning } from "./linux-apps.js";
import { launchMacApp, macBrew, readMacApps, readMacRunning } from "./macos-apps.js";
import {
    aptInstall,
    aptRemove,
    availableManagers,
    brewInstall,
    brewRemove,
    flatpakInstall,
    flatpakRemove,
    type JobPlan,
    rootRoute,
    windowsUninstaller,
    wingetAnswers,
    wingetInstall,
    wingetRemove,
} from "./managers.js";
import { forgetWingetList, launchWindowsApp, readWindowsApps, readWindowsRunning } from "./windows-apps.js";

/* THE PROGRAMS WITH A WINDOW ON THIS COMPUTER, FOR THE SANDBOX'S APPS VIEW (2026-12-21): what is installed and running,
   opening one, and the installs and removals (app-jobs.ts), behind the tools in app-tools.ts. The platform's reading is
   held a minute and read again after every job; whether each app runs is read on every call. An install remembers which
   app it made (app-ledger.ts): the apps before it, read as it starts, against the apps after it. */

export interface AppsPlatform {
    readonly os: AppOs;
    readonly read: () => Promise<PlatformApp[]>;
    readonly running: () => Promise<RunningPrograms>;
    readonly launch: (app: PlatformApp) => Promise<void>;
    readonly managers: () => Promise<DeviceAppManager[]>;
    readonly installPlan: (manager: DeviceAppManager, pkg: string) => Promise<JobPlan>;
    // How it is taken out, given the managers here; undefined when it cannot be from here.
    readonly removePlan: (app: PlatformApp, managers: readonly DeviceAppManager[]) => JobPlan | undefined;
    // Drop what the platform holds about installed packages, after a job changed them.
    readonly forget?: () => void;
}

// The managers held ten minutes: whether winget answers or sudo asks a password changes rarely, and each look runs one.
const MANAGERS_MS = 10 * 60_000;
const held = <T>(ms: number, read: () => Promise<T>): (() => Promise<T>) => {
    let last: { at: number; value: Promise<T> } | undefined;
    return async () => {
        if (last === undefined || Date.now() - last.at > ms) {
            const value = read();
            last = { at: Date.now(), value };
            // allow(silent-catch): a failed read is not held; the next call asks again
            value.catch(() => {
                last = undefined;
            });
        }
        return await last.value;
    };
};

const linuxPlatform = (): AppsPlatform => {
    const managers = held(MANAGERS_MS, async () =>
        await availableManagers({ platform: "linux", has: async (program) => (await onPath(program)) !== undefined, wingetAnswers: async () => false, brew: async () => undefined, root: async () => await rootRoute() }),
    );
    return {
        os: "linux",
        read: async () => await readLinuxApps(),
        running: async () => await readLinuxRunning(),
        launch: async (app) => {
            if (app.launch.kind !== "desktop-entry") {
                throw new Error(`${app.name} has no desktop entry to open it by.`);
            }
            await launchLinuxApp(app.launch);
        },
        managers,
        installPlan: async (manager, pkg) => (manager === "flatpak" ? flatpakInstall(pkg) : aptInstall(pkg)),
        removePlan: (app, here) => {
            if (app.package?.manager === "flatpak" && here.includes("flatpak")) {
                return flatpakRemove(app.package.id, app.scope ?? "user");
            }
            return app.package?.manager === "debian" && here.includes("debian") ? aptRemove(app.package.id) : undefined;
        },
    };
};

const windowsPlatform = (): AppsPlatform => ({
    os: "windows",
    read: async () => await readWindowsApps(),
    running: async () => await readWindowsRunning(),
    launch: async (app) => {
        if (app.launch.kind !== "shortcut") {
            throw new Error(`${app.name} has no shortcut to open it by.`);
        }
        await launchWindowsApp(app.launch.path);
    },
    managers: held(MANAGERS_MS, async () => await availableManagers({ platform: "win32", has: async () => false, wingetAnswers, brew: async () => undefined, root: async () => undefined })),
    installPlan: async (_manager, pkg) => wingetInstall(pkg),
    removePlan: (app, here) => {
        if (app.package?.manager === "winget" && here.includes("winget")) {
            return wingetRemove(app.package.id);
        }
        return app.uninstaller === undefined ? undefined : windowsUninstaller(app.uninstaller.command, app.uninstaller.quiet);
    },
    forget: forgetWingetList,
});

const macPlatform = (): AppsPlatform => {
    const brew = held(MANAGERS_MS, macBrew);
    const brewOrRefuse = async (): Promise<string> => {
        const path = await brew();
        if (path === undefined) {
            throw new Error("This Mac has no Homebrew.");
        }
        return path;
    };
    let brewPath: string | undefined;
    return {
        os: "macos",
        read: async () => await readMacApps(),
        running: async () => await readMacRunning(),
        launch: async (app) => {
            if (app.launch.kind !== "bundle") {
                throw new Error(`${app.name} is not an app bundle.`);
            }
            await launchMacApp(app.launch.path);
        },
        managers: async () => {
            brewPath = await brew();
            return await availableManagers({ platform: "darwin", has: async () => false, wingetAnswers: async () => false, brew: async () => brewPath, root: async () => undefined });
        },
        installPlan: async (_manager, pkg) => brewInstall(pkg, await brewOrRefuse()),
        removePlan: (app, here) => (app.package?.manager === "brew" && here.includes("brew") && brewPath !== undefined ? brewRemove(app.package.id, brewPath) : undefined),
    };
};

export const machinePlatform = (platform: NodeJS.Platform = process.platform): AppsPlatform | undefined =>
    platform === "linux" ? linuxPlatform() : platform === "win32" ? windowsPlatform() : platform === "darwin" ? macPlatform() : undefined;

// How long a reading of the installed apps is used again.
const READING_MS = 60_000;

export interface NativeApps {
    readonly installed: () => Promise<DeviceApps>;
    readonly job: (id: string) => DeviceAppJobRead | undefined;
    // Its name, once opened.
    readonly launch: (app: string) => Promise<string>;
    readonly install: (args: InstallAppArgs) => Promise<DeviceAppJob>;
    readonly uninstall: (app: string) => Promise<DeviceAppJob>;
    readonly cancel: (id: string) => CancelAnswer;
    readonly idle: () => Promise<void>;
}

export interface NativeAppsDeps {
    readonly platform: AppsPlatform;
    readonly ledger?: AppLedger;
    readonly runner?: StepRunner | undefined;
}

// The platform's reading, held READING_MS and dropped after a job; a failed one is not held.
const heldReading = (platform: AppsPlatform) => {
    let reading: { at: number; apps: Promise<PlatformApp[]> } | undefined;
    return {
        read: async (fresh = false): Promise<PlatformApp[]> => {
            if (fresh || reading === undefined || Date.now() - reading.at > READING_MS) {
                const apps = platform.read();
                reading = { at: Date.now(), apps };
                // allow(silent-catch): a failed reading is not held; the caller hears it and the next call reads again
                apps.catch(() => {
                    reading = undefined;
                });
            }
            return await reading.apps;
        },
        forget: (): void => {
            platform.forget?.();
            reading = undefined;
        },
    };
};

const isOf = (app: PlatformApp, job: DeviceAppJob): boolean => app.package?.manager === job.package?.manager && app.package?.id === job.package?.id;

// The app an install made: one that was not there before it and has its package, else the first new one, else one
// that has its package (an install over an app already there).
const madeBy = (job: DeviceAppJob, earlier: ReadonlySet<string> | undefined, after: readonly PlatformApp[]): PlatformApp | undefined => {
    const same = (app: PlatformApp): boolean => isOf(app, job);
    const made = after.filter((app) => earlier !== undefined && !earlier.has(app.id));
    return made.find(same) ?? made[0] ?? after.find(same);
};

// What the ledger keeps of an install: its package and the listing it came from.
const rememberedOf = (job: DeviceAppJob): Remembered => {
    const remembered: Remembered = {};
    if (job.package !== undefined) {
        remembered.package = job.package;
    }
    if (job.listing !== undefined) {
        remembered.listing = job.listing;
    }
    return remembered;
};

// An app as the ledger knows it: the package this agent installed it from, where its own files do not say one.
const knownApp = (app: PlatformApp, kept: Remembered | undefined): PlatformApp =>
    app.package === undefined && kept?.package !== undefined ? { ...app, package: kept.package } : app;

// An install with a manager this computer lacks is refused before it starts.
const assertManager = (managers: readonly DeviceAppManager[], args: InstallAppArgs): void => {
    if (!managers.includes(args.manager)) {
        throw new Error(
            managers.length === 0
                ? `This computer has no package manager this agent installs with, so ${args.name} cannot be installed from here.`
                : `This computer installs with ${managers.join(" and ")}, not ${args.manager}.`,
        );
    }
};

// A cancelled install taken out again: only the app it put here. One that was here before it stays, and so does a new one
// whose files do not say this package, which may be somebody else's.
const undoOf =
    (platform: AppsPlatform, reading: ReturnType<typeof heldReading>) =>
    async (io: Parameters<JobPlan>[0], job: DeviceAppJob, earlier: ReadonlySet<string> | undefined): Promise<void> => {
        reading.forget();
        const made = (await reading.read()).find((app) => earlier?.has(app.id) === false && isOf(app, job));
        if (made !== undefined) {
            io.set({ detail: "Taking it out again" });
            await platform.removePlan(made, await platform.managers())?.(io);
        }
    };

export const createNativeApps = (deps: NativeAppsDeps): NativeApps => {
    const { platform } = deps;
    const ledger = deps.ledger ?? fileLedger();
    const reading = heldReading(platform);
    const read = reading.read;
    const takeOut = undoOf(platform, reading);

    // The apps an install found before it ran, by job, to tell which one it made.
    const before = new Map<string, ReadonlySet<string>>();

    const ended = async (job: DeviceAppJob): Promise<Partial<Pick<DeviceAppJob, "app">> | undefined> => {
        reading.forget();
        const earlier = before.get(job.id);
        before.delete(job.id);
        if (job.phase !== "done") {
            return undefined;
        }
        if (job.op === "remove") {
            if (job.app !== undefined) {
                await ledger.forget(job.app);
            }
            return undefined;
        }
        const app = madeBy(job, earlier, await read(true));
        if (app === undefined) {
            return undefined;
        }
        await ledger.remember(app.id, rememberedOf(job));
        return { app: app.id };
    };

    const jobs: AppJobs = createAppJobs({ runner: deps.runner, ended });

    const find = async (id: string): Promise<PlatformApp> => {
        const app = (await read()).find((entry) => entry.id === id) ?? (await read(true)).find((entry) => entry.id === id);
        if (app === undefined) {
            throw new Error(`No app "${id}" is installed on this computer: list them again with installed_apps.`);
        }
        return app;
    };

    return {
        installed: async () => {
            const [apps, running, managers, remembered] = await Promise.all([
                read(),
                // allow(silent-catch): an unreadable process list says nothing runs, and the apps are still listed
                platform.running().catch(() => NOTHING_RUNNING),
                platform.managers(),
                ledger.read(),
            ]);
            const said = apps.map((app) => {
                const kept = remembered.get(app.id);
                const known = knownApp(app, kept);
                const one = deviceAppOf(known, isRunning(app.running, running), platform.removePlan(known, managers) !== undefined);
                if (kept?.listing !== undefined) {
                    one.listing = kept.listing;
                }
                return one;
            });
            return { os: platform.os, managers, apps: said, jobs: jobs.list() };
        },
        job: (id) => jobs.read(id),
        launch: async (id) => {
            const app = await find(id);
            await platform.launch(app);
            return app.name;
        },
        install: async (args) => {
            assertManager(await platform.managers(), args);
            const plan = await platform.installPlan(args.manager, args.package);
            const job = jobs.start({
                op: "install",
                name: args.name,
                listing: args.listing,
                package: { manager: args.manager, id: args.package },
                plan: async (io) => {
                    before.set(job.id, new Set((await read(true)).map((app) => app.id)));
                    await plan(io);
                },
                undo: async (io) => await takeOut(io, job, before.get(job.id)),
            });
            return job;
        },
        uninstall: async (id) => {
            const app = await find(id);
            const known = knownApp(app, (await ledger.read()).get(app.id));
            const plan = platform.removePlan(known, await platform.managers());
            if (plan === undefined) {
                throw new Error(`${app.name} cannot be removed from here: neither a package manager nor an uninstaller this agent can run knows it.`);
            }
            return jobs.start({ op: "remove", name: app.removes ?? app.name, app: app.id, package: known.package, plan });
        },
        cancel: (id) => jobs.cancel(id),
        idle: async () => await jobs.idle(),
    };
};
