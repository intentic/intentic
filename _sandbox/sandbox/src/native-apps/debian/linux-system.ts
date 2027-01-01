import type { AptRunner, CommandRunner, Downloader } from "./apt.js";
import type { ArchiveLookup } from "./archive/archive.js";
import type { CatalogApp } from "./linux-catalog.js";
import type { Dock } from "./dock.js";
import type { AppImagePlaces, ReadApp } from "./installed.js";
import type { AppJobs } from "./jobs.js";
import type { KeptInstalls } from "./kept-installs.js";
import type { DesktopOpened, OpenOptions } from "./open.js";
import type { ScreenLaunched, ScreenOpenOptions } from "../../desktop/screen-apps.js";
import type { QuitPlace } from "../quit.js";
import type { PackageFacts, ProcessInfo } from "./system.js";

/* WHAT THE LINUX APPS SOURCE READS AND RUNS (2026-12-21), as one object: apt and dpkg, the desktop entries, the process
   table, the desktop and the owner's screen, the environment's declarations and the agents a Fix press starts.
   sources/debian-source.ts wires the real ones; the tests hand in their own, so linux-apps.ts and the presses it is
   made of run without apt, dpkg or a display. */

export interface LinuxAppsSystem {
    readonly apt: AptRunner;
    readonly command: CommandRunner;
    readonly download: Downloader;
    // This sandbox's processor as Debian names it (`amd64`, `arm64`).
    readonly arch: string;
    readonly publish: () => void;
    // The desktop entries a launcher shows, with icons, from the system's data directories and this source's own.
    readonly entries: () => Promise<readonly ReadApp[]>;
    readonly owners: (files: readonly string[]) => Promise<ReadonlyMap<string, string>>;
    readonly packages: (names: readonly string[]) => Promise<ReadonlyMap<string, PackageFacts>>;
    readonly debField: (file: string, field: string) => Promise<string | undefined>;
    // Whether one version of a package is newer than another, as dpkg orders them.
    readonly newer: (one: string, other: string) => Promise<boolean>;
    readonly sinceBirth: () => Promise<ReadonlySet<string>>;
    readonly processes: () => Promise<readonly ProcessInfo[]>;
    readonly resolveProgram: (command: string) => Promise<string | undefined>;
    // Whether the package lists have been read here at all, which download sizes need.
    readonly listsRead: () => Promise<boolean>;
    readonly gpu: () => boolean;
    // Whether this sandbox may draw on the owner's screen now.
    readonly drawing: () => Promise<boolean>;
    readonly openOnDesktop: (argv: readonly string[], options: OpenOptions) => Promise<DesktopOpened>;
    // Starts an installed app's entry on the owner's screen (screen-apps.ts launchScreenApp); refuses as AppRefusal.
    readonly openOnScreen: (entryId: string, options: ScreenOpenOptions) => Promise<ScreenLaunched>;
    // Told why an app that should have opened on the owner's screen opens on the sandbox desktop instead, for the log.
    readonly notOnScreen: (key: string, reason: string) => void;
    // What a quit reads and does here (quit.ts).
    readonly quit: QuitPlace;
    // The log the last desktop open of this app wrote, for a Fix press.
    readonly openLog: (name: string) => Promise<string>;
    readonly declarations: {
        // Every package declared in the environment as an app.
        readonly declared: () => Promise<ReadonlySet<string>>;
        // Declares it so a rebuild keeps it; answers why it could not be, or undefined once it is.
        readonly declare: (name: string) => Promise<string | undefined>;
        readonly undeclare: (name: string) => Promise<void>;
    };
    // What apps were installed from a file, for the next container (kept-installs.ts).
    readonly kept: KeptInstalls;
    // Counts an install or a removal as work under way, so a restart waits for it; answers the release.
    readonly hold: (label: string) => () => void;
    // A workspace file's real path, refused (undefined) outside the workspace or missing.
    readonly workspaceFile: (path: string) => Promise<string | undefined>;
    // Where AppImages are unpacked and their entries written.
    readonly appImages: AppImagePlaces;
    // Told whenever the desktop's windows change, to read `running` again; answers the stop.
    readonly onWindows: (listener: () => void) => () => void;
}

/** What every press of the source shares: the system, the catalog, its jobs and its dock. */
export interface LinuxAppsCore {
    readonly system: LinuxAppsSystem;
    readonly catalog: readonly CatalogApp[];
    readonly jobs: AppJobs;
    readonly dock: Dock;
    // Debian's other apps. The poll reads `resident` only; a search or an install may load the list.
    readonly archive: ArchiveLookup;
}
