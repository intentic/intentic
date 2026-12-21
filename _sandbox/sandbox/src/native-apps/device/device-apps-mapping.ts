import { createHash } from "node:crypto";
import {
    type DeviceApp,
    type DeviceAppJob,
    type DeviceAppManager,
    type DeviceAppPackage,
    DevicePackageIdSchema,
    type DeviceAppWait,
} from "@intentic/sandbox-contract/schemas/device-apps";
import {
    type AppFit,
    type AppJob,
    type AppListing,
    type AppMark,
    type AppOs,
    type AppPackages,
    devicePlace,
    type InstalledApp,
} from "@intentic/sandbox-contract/schemas/native-apps";
import type { DeviceSeen } from "./device-places.js";

/* WHAT A COMPUTER'S AGENT SAYS, AS THE APPS VIEW DRAWS IT (2026-12-21): its apps as installed apps keyed
   `device:<computer>:<app>`, its jobs as jobs whose id is `<computer>:<job>`, and the catalog's listings as fits wherever
   one of the computer's package managers has a package id for them. Pure: the source (sources/device-source.ts) holds
   the readings these are made from. */

const DEVICE_SOURCE = "device";

// A key or a job id read back into the computer and its agent's own id: computer ids hold no colon (hosts.ts), so the
// first colon after the source's own is the one.
const split = (text: string): { readonly device: string; readonly id: string } | undefined => {
    const at = text.indexOf(":");
    return at <= 0 || at === text.length - 1 ? undefined : { device: text.slice(0, at), id: text.slice(at + 1) };
};

export const appKey = (device: string, app: string): string => `${DEVICE_SOURCE}:${device}:${app}`;
export const keyParts = (key: string): { readonly device: string; readonly app: string } | undefined => {
    const parts = key.startsWith(`${DEVICE_SOURCE}:`) ? split(key.slice(DEVICE_SOURCE.length + 1)) : undefined;
    return parts === undefined ? undefined : { device: parts.device, app: parts.id };
};

const jobId = (device: string, job: string): string => `${device}:${job}`;
export const jobParts = (id: string): { readonly device: string; readonly job: string } | undefined => {
    const parts = split(id);
    return parts === undefined ? undefined : { device: parts.device, job: parts.id };
};

// How a fit's row says the way it installs there.
export const HOW = { winget: "winget", flatpak: "Flatpak", debian: "apt", brew: "Homebrew" } as const satisfies Record<DeviceAppManager, string>;

// The managers a computer installs with before its agent has said: each OS's own, Linux's Flatpak before apt.
export const defaultManagers = (os: AppOs): DeviceAppManager[] => (os === "windows" ? ["winget"] : os === "macos" ? ["brew"] : ["flatpak", "debian"]);

// The first of the computer's managers, in its order, that the listing has a package id for.
export const packageFor = (packages: AppPackages, managers: readonly DeviceAppManager[]): DeviceAppPackage | undefined => {
    for (const manager of managers) {
        const id = packages[manager];
        if (id !== undefined && DevicePackageIdSchema.safeParse(id).success) {
            return { manager, id };
        }
    }
    return undefined;
};

// The listing an installed app came from: the one its agent remembers, else the one whose package id is its package's.
const listingOf = (listings: readonly AppListing[], app: Pick<DeviceApp, "listing" | "package">): AppListing | undefined =>
    listings.find((listing) => listing.id === app.listing) ??
    (app.package === undefined ? undefined : listings.find((listing) => app.package !== undefined && listing.packages[app.package.manager] === app.package.id));

// Tile colours for an app the catalog does not know, picked by its name so it keeps one.
const TILE_COLORS = ["#4f6d8f", "#6b5b95", "#2e7d6b", "#8d5a3b", "#7a6a2f", "#3b6e8d", "#8f4f6d", "#556b2f"];

const markOf = (name: string, icon: string | undefined, listing: AppListing | undefined): AppMark => {
    if (listing !== undefined) {
        return listing.mark;
    }
    const color = TILE_COLORS[(createHash("sha256").update(name).digest()[0] ?? 0) % TILE_COLORS.length] ?? "#4f6d8f";
    return icon === undefined ? { color } : { color, image: icon };
};

export const installedOf = (seen: Pick<DeviceSeen, "id" | "os">, app: DeviceApp, listings: readonly AppListing[], problem: string | undefined): InstalledApp => {
    const listing = listingOf(listings, app);
    const installed: InstalledApp = {
        key: appKey(seen.id, app.id),
        place: devicePlace(seen.id),
        source: DEVICE_SOURCE,
        build: seen.os,
        name: app.name,
        mark: markOf(app.name, app.icon, listing),
        running: app.running,
        opens: "device",
        removable: app.removable,
    };
    if (listing !== undefined) {
        installed.listing = listing.id;
    }
    if (app.version !== undefined) {
        installed.version = app.version;
    }
    if (problem !== undefined) {
        installed.problem = problem.slice(0, 300);
    }
    return installed;
};

// Where on the computer a waiting job is answered, said for the person who will walk over to it.
const waitingWords = (device: string, waiting: DeviceAppWait | undefined): string => {
    switch (waiting) {
        case "elevation":
            return `Windows asks for an administrator's yes on ${device}'s screen`;
        case "password":
            return `A password prompt on ${device}'s screen`;
        case "installer":
            return `The installer's window on ${device}'s screen`;
        default:
            return `A prompt on ${device}'s screen`;
    }
};

export const jobOf = (device: string, job: DeviceAppJob, listings: readonly AppListing[]): AppJob => {
    const listing = listingOf(listings, job);
    const said: AppJob = {
        id: jobId(device, job.id),
        op: job.op,
        place: devicePlace(device),
        source: DEVICE_SOURCE,
        name: job.name,
        mark: markOf(job.name, undefined, listing),
        phase: job.phase,
        fixable: job.phase === "failed",
        startedAt: job.startedAt,
        updatedAt: job.updatedAt,
    };
    const listed = job.listing ?? listing?.id;
    if (listed !== undefined) {
        said.listing = listed;
    }
    if (job.app !== undefined) {
        said.key = appKey(device, job.app);
    }
    if (job.progress !== undefined) {
        said.progress = job.progress;
    }
    if (job.detail !== undefined) {
        said.detail = job.detail;
    }
    if (job.phase === "waiting") {
        said.window = waitingWords(device, job.waiting);
    }
    if (job.error !== undefined) {
        said.error = job.error;
    }
    return said;
};

// One fit per listing the computer has a package for, in the way its agent would install it. A blocked computer still
// gets its fits: the row says what would install there once the block is lifted.
export const fitsOf = (listings: readonly AppListing[], seen: Pick<DeviceSeen, "id" | "os">, managers: readonly DeviceAppManager[]): AppFit[] =>
    listings.flatMap((listing): AppFit[] => {
        const found = packageFor(listing.packages, managers);
        return found === undefined
            ? []
            : [
                  {
                      listing: listing.id,
                      place: devicePlace(seen.id),
                      source: DEVICE_SOURCE,
                      build: seen.os,
                      how: HOW[found.manager],
                      verdict: "untested",
                      facts: [],
                      shots: [],
                      recommended: true,
                  },
              ];
    });
