import { join } from "node:path";
import type { AppMark, AppOpens, InstalledApp } from "@intentic/sandbox-contract/schemas/native-apps";
import { APP_KEY_PATTERN, SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import type { DesktopEntry } from "@intentic/desktop-automation/desktop-entries";
import { opt } from "../../opt.js";
import { commandsOf, type HeldCommand } from "./commands.js";
import type { KeptInstall } from "./kept-installs.js";
import { type CatalogApp, packageHere } from "./linux-catalog.js";
import type { PackageFacts, ProcessInfo } from "./system.js";

/* THE SANDBOX'S DOCK (2026-12-21): every app with a window installed here, read from the desktop entries a launcher
   shows (screen-apps.ts), each matched to its catalog listing by the desktop ids the catalog knows for it (or its
   Flathub id, which is a desktop id too). A package's other entries (calibre's e-book viewer, KiCad's PCB editor) are
   parts of the app its first one opens, and stay out of the dock while that one is there. The Windows apps source's
   own entries (X-Intentic-WinApp, under its share directory) are its to list, not this one's. Pure: the files, dpkg's
   answers and the process table are read by the caller. */

const SOURCE = "debian";

/** One desktop entry as this source reads it: the launcher's entry, its file and text, and its icon as a data: URL. */
export interface ReadApp {
    readonly entry: DesktopEntry;
    readonly file: string;
    readonly text: string;
    readonly icon: string | null;
}

/** What the source keeps about an installed app beside what the dock draws: how it starts and what removing it takes. */
export interface HeldApp {
    readonly app: InstalledApp;
    readonly entry: DesktopEntry;
    readonly file: string;
    // The package that owns its entry; undefined for an AppImage this source unpacked, or a hand-made entry.
    readonly owner: string | undefined;
    // The catalog's listing, when it matched one.
    readonly listing: CatalogApp | undefined;
    // An AppImage's folder under this source's own directory.
    readonly appImage: string | undefined;
    // What it was installed from, when that was a file (kept-installs.ts).
    readonly kept: KeptInstall | undefined;
    // What its listed commands start.
    readonly commands: readonly HeldCommand[];
}

export interface InstalledInputs {
    readonly apps: readonly ReadApp[];
    readonly catalog: readonly CatalogApp[];
    // Entry file → the package that owns it.
    readonly owners: ReadonlyMap<string, string>;
    // Package → its version and size, for installed ones.
    readonly packages: ReadonlyMap<string, PackageFacts>;
    // Packages `environment install` (or this source) declared in the sandbox's image.
    readonly declared: ReadonlySet<string>;
    // Packages installed since the container started: what the base image did not bring.
    readonly sinceBirth: ReadonlySet<string>;
    // What is kept of the apps installed from a file, by package or desktop entry id.
    readonly kept: ReadonlyMap<string, KeptInstall>;
    // Where this source puts AppImages.
    readonly appImages: AppImagePlaces;
    // Each key's running test, from the process table.
    readonly running: (app: { readonly key: string; readonly entry: DesktopEntry; readonly appImage: string | undefined }) => boolean;
    // Where a press opens each app now, by its key.
    readonly opens: (key: string) => AppOpens;
    // Its last open's failure, by key.
    readonly problems: ReadonlyMap<string, string>;
}

// The Windows apps extension's entries: marked with its key, under its share folder in the workspace's machine-local state.
const WINDOWS_APP_KEY = /^X-Intentic-WinApp=/m;
const WINDOWS_APPS_FOLDER = "/.intentic/local/windows-apps/";

const under = (dir: string, file: string): boolean => file.startsWith(dir.endsWith("/") ? dir : `${dir}/`);
// The key an entry this source wrote for an AppImage carries: the folder it was unpacked into (appimage.ts).
export const APPIMAGE_KEY = "X-Intentic-AppImage";
const APPIMAGE_LINE = new RegExp(`^${APPIMAGE_KEY}=([a-z0-9][a-z0-9-]{0,63})$`, "m");

/** Where this source unpacks AppImages, and where it writes their entries (appimage.ts). */
export interface AppImagePlaces {
    readonly apps: string;
    readonly entries: string;
}

/** The folder an AppImage entry's app was unpacked into; undefined for any entry this source did not write. Pure. */
export const appImageFolderOf = (places: AppImagePlaces, file: string, text: string): string | undefined => {
    const slug = APPIMAGE_LINE.exec(text)?.[1];
    return slug === undefined || !under(places.entries, file) ? undefined : join(places.apps, slug);
};

/** The listing whose desktop ids (or Flathub id) name this entry, and whether the entry is its main window. Pure. */
const listingOfEntry = (catalog: readonly CatalogApp[], id: string): { readonly listing: CatalogApp; readonly main: boolean } | undefined => {
    for (const listing of catalog) {
        const ids = listing.sandbox?.desktop ?? [];
        const at = ids.indexOf(id);
        if (at !== -1) {
            return { listing, main: at === 0 };
        }
        if (listing.packages.flatpak === id) {
            return { listing, main: true };
        }
    }
    return undefined;
};

// A colour for an app the catalog does not know, the same one every time for the same name.
const PALETTE = ["#4F6D7A", "#6A4C93", "#1982C4", "#8AC926", "#FF595E", "#C05621", "#2B6CB0", "#2F855A", "#B83280", "#4A5568"] as const;

export const colorOf = (name: string): string => {
    let hash = 0;
    for (const char of name) {
        hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
    }
    return PALETTE[hash % PALETTE.length] ?? PALETTE[0];
};

const markOf = (listing: CatalogApp | undefined, name: string, icon: string | null): AppMark => ({
    ...(listing?.mark ?? { color: colorOf(name) }),
    ...opt("image", icon ?? undefined),
});

// An entry the Windows apps source wrote is its own to list.
const windowsApp = ({ file, text }: ReadApp): boolean => file.includes(WINDOWS_APPS_FOLDER) || WINDOWS_APP_KEY.test(text);

// What the owner may remove from here: an app installed from a file, a package declared in the environment or installed
// since the container started, never what the image brought.
const removableOf = (inputs: InstalledInputs, owner: string | undefined, fromFile: boolean, listingPackage: string | undefined): boolean =>
    fromFile ||
    (owner !== undefined && (inputs.declared.has(owner) || inputs.sinceBirth.has(owner))) ||
    (listingPackage !== undefined && inputs.declared.has(listingPackage));

const heldOf = (inputs: InstalledInputs, read: ReadApp, matched: ReturnType<typeof listingOfEntry>): HeldApp => {
    const { entry, file, text, icon } = read;
    const key = `${SOURCE}:${entry.id}`;
    const owner = inputs.owners.get(file);
    const appImage = appImageFolderOf(inputs.appImages, file, text);
    const kept = inputs.kept.get(owner ?? entry.id);
    const facts = owner === undefined ? undefined : inputs.packages.get(owner);
    const name = matched?.main === true ? matched.listing.name : entry.name;
    const commands = commandsOf(read, matched?.listing);
    const app: InstalledApp = {
        key,
        place: SANDBOX_PLACE,
        source: SOURCE,
        ...opt("listing", matched?.listing.id),
        build: "linux",
        name,
        mark: markOf(matched?.listing, name, icon),
        running: inputs.running({ key, entry, appImage }),
        opens: inputs.opens(key),
        ...opt("version", facts?.version),
        ...opt("sizeBytes", facts?.sizeBytes),
        ...opt("problem", inputs.problems.get(key)),
        removable: removableOf(inputs, owner, appImage !== undefined || kept !== undefined, matched && packageHere(matched.listing)),
        stoppable: true,
        ...(commands.length === 0 ? {} : { commands: commands.map(({ id, label }) => ({ id, label })) }),
    };
    return { app, entry, file, owner, listing: matched?.listing, appImage, kept, commands };
};

/** Every installed app this source lists, in name order. Pure. */
export const installedApps = (inputs: InstalledInputs): HeldApp[] => {
    const own = inputs.apps.filter((app) => !windowsApp(app));
    const shown = new Set(own.map(({ entry }) => entry.id));
    const held: HeldApp[] = [];
    for (const app of own) {
        if (!APP_KEY_PATTERN.test(`${SOURCE}:${app.entry.id}`)) {
            continue;
        }
        const matched = listingOfEntry(inputs.catalog, app.entry.id);
        const mainId = matched?.listing.sandbox?.desktop?.[0];
        // A part of an app whose own window is listed already.
        if (matched !== undefined && !matched.main && mainId !== undefined && shown.has(mainId)) {
            continue;
        }
        held.push(heldOf(inputs, app, matched));
    }
    return held.toSorted((one, other) => one.app.name.localeCompare(other.app.name));
};

/** What an app's processes are known by: its program, its AppImage folder, and the groups this source started it in. */
export interface AppProcessTest {
    readonly program: string | undefined;
    readonly groups: ReadonlySet<number>;
    readonly folder: string | undefined;
}

/** The app's own processes among these: its program (or the script an interpreter runs), those in a group this source
 *  started it in, and anything run from its AppImage folder. Pure. */
export const appProcesses = (processes: readonly ProcessInfo[], app: AppProcessTest): ProcessInfo[] =>
    processes.filter(
        (each) =>
            app.groups.has(each.group) ||
            (app.program !== undefined && (each.exe === app.program || each.argv[0] === app.program || each.argv[1] === app.program)) ||
            (app.folder !== undefined && each.exe !== undefined && under(app.folder, each.exe)),
    );

/** Whether one of these processes is the app. Pure. */
export const runsApp = (processes: readonly ProcessInfo[], app: AppProcessTest): boolean => appProcesses(processes, app).length > 0;
