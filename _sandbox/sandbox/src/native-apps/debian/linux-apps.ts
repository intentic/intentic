import type { AppFixInput, AppFixStarted, AppInstallFile, AppJob, AppPlaceInfo, AppSourceAnswer, AppStopKey, AppStopped } from "@intentic/sandbox-contract/schemas/native-apps";
import { SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { quit } from "../quit.js";
import type { AppSource, FixStarter } from "../source.js";
import { type ArchiveLookup, installedFromArchive, noArchive } from "./archive/archive.js";
import { type CatalogApp, linuxCatalog, listingOf, packageHere } from "./linux-catalog.js";
import { createDock } from "./dock.js";
import { fitFor } from "./fits.js";
import { install, installFile, installNamed, installUnpacked, type UnpackedApp } from "./installs.js";
import type { HeldApp } from "./installed.js";
import { type AppJobs, createJobs, SOURCE } from "./jobs.js";
import type { LinuxAppsCore, LinuxAppsSystem } from "./linux-system.js";
import { fixJob, fixOpen, open, remove, stop } from "./presses.js";
import { keepRestoring, type RestoreInput } from "./restore.js";
import { createSizes } from "./sizes.js";

/* THE SANDBOX'S OWN LINUX APPS (2026-12-21), the `debian` source of the Apps view (native-apps.ts): the curated Linux
   catalog (linux-catalog.ts), how each listing would run here (a Debian package or its maker's own, checked or not on this
   sandbox's desktop),
   every app with a window installed here (installed.ts), and the presses: install with apt as a job (jobs.ts), from a
   .deb or an AppImage the owner uploaded, open on the owner's screen or the sandbox desktop, quit, remove, and hand a
   failure to an agent. An app installed by name is declared in the sandbox's environment as `environment install` declares
   one, so a rebuild brings it back, and of one from a file the file is kept for the next container (kept-installs.ts);
   removing it takes both out.

   Everything it reads or runs comes through `LinuxAppsSystem` (linux-system.ts), so the logic is tested without apt,
   dpkg or a display (debian-source.ts wires the real ones). The presses live beside it: installs.ts and presses.ts,
   over the jobs (jobs.ts), the dock (dock.ts), the download sizes (sizes.ts) and the fits (fits.ts). */

export interface LinuxApps extends AppSource {
    installFile(input: AppInstallFile): Promise<AppJob>;
    fix(input: AppFixInput, start: FixStarter): Promise<AppFixStarted>;
    stop(input: AppStopKey): Promise<AppStopped>;
    // What is installed, with where each came from: what a copy to another sandbox is made of (copies/kinds/app-kind.ts).
    readonly held: () => Promise<readonly HeldApp[]>;
    // The installs a copy makes that no press does: a package the catalog may not list, and an app that is one folder.
    readonly installNamed: (packageName: string, name: string, update?: true) => AppJob;
    readonly installUnpacked: (app: UnpackedApp) => AppJob;
    // Installs again, in the background, every app installed from a file that this container lacks (restore.ts).
    readonly restore: (input: RestoreInput) => Promise<void>;
    // The .deb an installed app of this version was installed from, where it is kept.
    readonly keptDeb: (packageName: string, version: string) => Promise<string | undefined>;
    readonly follow: AppJobs["follow"];
    // Quits programs known by their process, as `stop` quits an app: asked, or with `force` ended.
    readonly quitPrograms: (pids: readonly number[], force?: boolean) => Promise<AppStopped>;
    // Every job started so far has ended: for tests.
    readonly idle: () => Promise<void>;
}

const ACTIVE: ReadonlySet<AppJob["phase"]> = new Set(["queued", "download", "setup", "install", "waiting"]);

export const createLinuxApps = (system: LinuxAppsSystem, catalog: readonly CatalogApp[] = linuxCatalog(), archive: ArchiveLookup = noArchive): LinuxApps => {
    const sizes = createSizes(system, catalog, () => jobs.list().some((job) => ACTIVE.has(job.phase)));
    const jobs = createJobs({ apt: system.apt, command: system.command, download: system.download, publish: system.publish, hold: system.hold, ended: () => sizes.forget() });
    const core: LinuxAppsCore = { system, catalog, jobs, dock: createDock(system, catalog, () => archive.resident()), archive };

    return {
        id: SOURCE,
        label: "Linux apps",
        files: [".deb", ".appimage"],
        idle: () => jobs.idle(),

        state: async (places: readonly AppPlaceInfo[]): Promise<AppSourceAnswer> => {
            core.dock.watch();
            sizes.sweep();
            const here = places.some((place) => place.place === SANDBOX_PLACE);
            const machine = { gpu: system.gpu(), arch: system.arch };
            const held = here ? await core.dock.read() : [];
            // Only apps already installed, and only once a search has loaded the list. Never the whole archive.
            const extra = installedFromArchive(
                catalog,
                held.map((app) => ({ listing: app.listing, version: app.app.version })),
                machine,
            );
            return {
                listings: [...catalog.map(listingOf), ...extra.listings],
                fits: [
                    ...(here
                        ? catalog.flatMap((listing) => {
                              const name = packageHere(listing);
                              return name === undefined ? [] : [fitFor(listing, machine, sizes.of(name))];
                          })
                        : []),
                    ...extra.fits,
                ],
                installed: held.map((app) => app.app),
                jobs: [...jobs.list()],
            };
        },
        archive: (input) => archive.search(input),
        held: () => core.dock.read(),
        installNamed: (packageName, name, update) => installNamed(core, packageName, name, update),
        installUnpacked: (app) => installUnpacked(core, app),
        restore: (input) => keepRestoring(core, input),
        keptDeb: async (packageName, version) => {
            const kept = (await system.kept.list()).get(packageName);
            return kept?.how.kind === "deb" && kept.how.version === version ? system.kept.fileOf(packageName, kept.how) : undefined;
        },
        follow: (id, moved) => jobs.follow(id, moved),
        quitPrograms: (pids, force = false) => quit(system.quit, () => pids, force),
        install: (input) => install(core, input),
        installFile: (input) => installFile(core, input),
        open: (input) => open(core, input),
        stop: (input) => stop(core, input),
        remove: (input) => remove(core, input),
        cancel: async (input) => {
            await jobs.cancel(input.id);
        },
        fix: (input, start) => ("job" in input ? fixJob(core, input.job.id, start) : fixOpen(core, input.key, start)),
    };
};
