import type { LinkQuery } from "@intentic/sandbox-contract/app-routes";
import type { LocationQuery, LocationQueryValue, RouteLocationRaw } from "vue-router";
import { here, page } from "../../../lib/routes/links";
import type { DeviceCardFix } from "./deviceAttention";

// The Devices view's addresses. Selection lives in the URL so a machine is deep-linkable and the back
// button works; kept here so the board's cards, the device page's back link and the view's own reader cannot
// disagree about the shape. Each is made in the frame and sandbox the reader is in (lib/routes/links.ts `here`).

/** The fleet board: every machine, nothing selected. */
export const boardRoute = (): RouteLocationRaw => ({ path: here(page.devices()), query: {} });

/** What the view is asked with to open the dialog that syncs this sandbox's files to a computer (or mirrors its ports). */
export const SYNC_QUERY = `sync`;

/** That dialog, over the board. */
export const syncRoute = (): string => here(page.devices({ query: { [SYNC_QUERY]: `new` } }));

/** The board's two faces: the computers as tiles, or which computer runs which sandbox (`?view=placement`). */
export type BoardView = `computers` | `placement`;

/** The board on one of its faces; the computers' face is the bare address, so every older link still lands on it. */
export const boardViewRoute = (view: BoardView): RouteLocationRaw => ({ path: here(page.devices()), query: view === `placement` ? { view } : {} });

/** The face the URL asks for, or undefined where it names none (or one this build does not know). */
export const boardViewOf = (value: LocationQueryValue | LocationQueryValue[] | undefined): BoardView | undefined =>
    value === `placement` || value === `computers` ? value : undefined;

/** The open part of a machine's page, in its address (features/sandbox/devices/map/machineMap.ts reads and writes it). */
export const PART_QUERY = `part`;

export const deviceRoute = (key: string): RouteLocationRaw => ({ path: here(page.devices()), query: { device: key } });

/** One side of a machine, by its own key, where its agent is updated. */
export const sideRoute = (key: string, side: string): RouteLocationRaw => ({ path: here(page.devices()), query: { device: key, [PART_QUERY]: `side:${side}` } });

/** Where a machine's Files stand: which of its connections, the folder open there, and the file shown over it. */
export interface FilesPlace {
    readonly connection?: string | undefined;
    readonly folder?: string | undefined;
    readonly file?: string | undefined;
}

// What the Files part adds to the address, dropped again by every other part (DevicePage.vue `partRoute`).
export const FILES_QUERIES = [`connection`, `folder`, `file`] as const;

export const filesPlaceOf = (query: LocationQuery): FilesPlace => ({
    connection: selectedKey(query[`connection`]),
    folder: selectedKey(query[`folder`]),
    file: selectedKey(query[`file`]),
});

/** One machine's Files, at a folder of one of its connections, with a file open over it. */
export const filesRoute = (key: string, { connection, folder, file }: FilesPlace = {}): RouteLocationRaw => ({
    path: here(page.devices()),
    query: { device: key, [PART_QUERY]: `files`, connection, folder, file },
});

/** The parts of a machine's page that screens of their own are opened from, and that their way back goes to. */
export type DoorPart = `remote` | `sound` | `camera`;

/** One machine's page at one of those parts. */
export const doorRoute = (key: string, part: DoorPart): RouteLocationRaw => ({ path: here(page.devices()), query: { device: key, [PART_QUERY]: part } });

/** One machine's page at its remote access, where its screens are opened from. */
export const remoteRoute = (key: string): RouteLocationRaw => doorRoute(key, `remote`);

/** The Backups section's anchor on a machine's page (features/sandbox/devices/backups/DeviceBackups.vue). */
export const BACKUPS_ANCHOR = `backups`;

/** One machine's page at its Backups section, which brings itself into view. */
export const backupsRoute = (key: string): RouteLocationRaw => ({ path: here(page.devices()), query: { device: key }, hash: `#${BACKUPS_ANCHOR}` });

/** What a phone's page is asked with for its screen. */
export const PHONE_SCREEN_QUERY = `screen`;

/** One machine's screen, full page: the machine, the connection whose screen it is, and the monitor when one was picked. */
export const screenRoute = (key: string, connection: string, monitor?: string): RouteLocationRaw => ({
    path: here(page.devices()),
    query: monitor === undefined ? { device: key, screen: connection } : { device: key, screen: connection, monitor },
});

/** One of the owner's phones, on the page that is its own. */
export const phoneRoute = (phone: string): RouteLocationRaw => here(page.phones(phone));

/** A phone's screen, full page, inside that page. */
export const phoneScreenRoute = (phone: string): RouteLocationRaw => here(page.phones(phone, { query: { [PHONE_SCREEN_QUERY]: `live` } }));

/** A listening session's transcript, read as it grows; from a machine's page, its way back goes there. */
export const transcriptRoute = (session: string, machine?: string): RouteLocationRaw => ({
    path: here(page.devices()),
    query: machine === undefined ? { transcript: session } : { device: machine, transcript: session },
});

/** A watching session's kept frames and events, read as they grow; from a machine's page, its way back goes there. */
export const watchingRoute = (session: string, machine?: string): RouteLocationRaw => ({
    path: here(page.devices()),
    query: machine === undefined ? { watching: session } : { device: machine, watching: session },
});

// The selected machine's key as the URL carries it. An array is what vue-router hands back for a repeated
// param (`?device=a&device=b`), which names no single machine.
export const selectedKey = (value: LocationQueryValue | LocationQueryValue[] | undefined): string | undefined =>
    typeof value === `string` && value !== `` ? value : undefined;

// A capability's tile by its catalog entry, for every link from this tab. Made from the page's own constructor, whose
// one parameter is the entry: when it was a route param named `card` until 21 Sep, three callers kept passing that,
// which vue-router drops without a word, so "Connect this device" opened the whole catalogue instead of its tile.
export const capabilityRoute = (entry: string, query?: LinkQuery): string => here(page.capabilities(entry, { query }));

// Where a concern's `card` fix leads: the card that ADDS a device, or an existing connection's own form. Kept
// here rather than in each surface that draws a concern, since a fix is an address and addresses live in one file.
export const cardRoute = (fix: DeviceCardFix): string =>
    capabilityRoute(fix.card, fix.connection === undefined ? undefined : { edit: fix.connection });
