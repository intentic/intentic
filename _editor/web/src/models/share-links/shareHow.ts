import type { PortSummary } from "@intentic/sandbox-contract/schemas/ports";
import type { PublicList } from "@intentic/sandbox-contract/schemas/public";
import type { ShareLinkSource, ShareLinksList, ShareLinksUnavailable } from "@intentic/sandbox-contract/schemas/share-link";

// HOW A THING IS SHARED (2026-12-19, one Share for everything). The Share dialog asks what, then how:
// - Live, from this sandbox: a file or folder is copied into `public/`, a conversation becomes a shared link this sandbox
//   keeps itself, an app's port is forwarded. It opens only while this sandbox runs.
// - Snapshot: a shared link the platform keeps, which opens while this sandbox is off and may ask for a sign-in. A running
//   app has no snapshot: it is a process, not a file.
// Pure: the dialog draws it, the tests read it.

export type ShareHow = `live` | `snapshot`;

/** A running app, as the Apps work hands it over (models/share-links/shareLinkAsk.ts `askAppShare`): the port this sandbox
 *  forwards for it (a runner's own port with `runner`), or the outside address it already has (a panel's preview). */
export interface AppShareSource {
    readonly kind: `app`;
    readonly port?: number | undefined;
    readonly runner?: string | undefined;
    readonly url?: string | undefined;
}

/** What the Share dialog opens on: anything a snapshot can copy, or an app. */
export type ShareSource = ShareLinkSource | AppShareSource;

/** Why Snapshot cannot be picked: an app has none, or this sandbox cannot make links now. */
export type SnapshotHeld = `app` | ShareLinksUnavailable;

/** Undefined while the sandbox has not said (a press then waits for its answer), and where a snapshot can be made. */
export const snapshotHeld = (source: ShareSource | undefined, list: ShareLinksList | undefined): SnapshotHeld | undefined => {
    if (source?.kind === `app`) {
        return `app`;
    }
    if (list === undefined || list.available) {
        return undefined;
    }
    return list.unavailable ?? `unreachable`;
};

/** Why Live cannot be picked: it sits in `public/` already, or this sandbox has no address to serve a link from. */
export type LiveHeld = `in-outbox` | `no-address`;

const OUTBOX = `public/`;

/** Whether a path already sits in `public/`: it is live as it is, and copying it there again is refused. */
const inOutbox = (path: string): boolean => path === `public` || path.startsWith(OUTBOX);

/** What sits in `public/` is live already, and its row above says where. */
export const liveHeld = (source: ShareSource | undefined, list: ShareLinksList | undefined): LiveHeld | undefined => {
    if (source?.kind === `conversation`) {
        return list?.keepsHere === false ? `no-address` : undefined;
    }
    return source !== undefined && source.kind !== `app` && inOutbox(source.path) ? `in-outbox` : undefined;
};

/** Snapshot where it can be made (it reaches further: off, password, sign-in), else Live. */
export const defaultHow = (source: ShareSource | undefined, list: ShareLinksList | undefined): ShareHow =>
    snapshotHeld(source, list) === undefined ? `snapshot` : `live`;

const trimSlashes = (path: string): string => path.replace(/\/+$/u, ``);

/** Where a file or folder lands in `public/` when shared live: its own name at the top, as `public.publish` copies it. */
export const outboxPathOf = (path: string): string => {
    const clean = trimSlashes(path);
    return inOutbox(clean) ? clean.slice(OUTBOX.length) : (clean.split(`/`).at(-1) ?? clean);
};

const encodePath = (path: string): string => path.split(`/`).map(encodeURIComponent).join(`/`);

/** A file or folder live in `public/` under the name sharing it live would use. */
export interface OutboxEntry {
    /** Inside the outbox, as `public.unpublish` names it. */
    readonly path: string;
    readonly url: string | undefined;
    /** Why the outbox refuses to serve it, for a file it holds but does not serve. */
    readonly blocked: string | undefined;
    readonly modifiedAt: number;
    /** It is the very thing shared, sitting in `public/`, rather than a copy made from it: Update has nothing to copy. */
    readonly itself: boolean;
}

/**
 * The outbox entry a file or folder is live as: its own path when it sits in `public/`, else the name Share live copies
 * it to. Matched by that name, as the copy is made: another file of the same name shared live is the same entry, and
 * sharing this one live replaces it.
 */
export const outboxEntryOf = (source: ShareSource | undefined, outbox: PublicList | undefined): OutboxEntry | undefined => {
    if (outbox === undefined || source === undefined || (source.kind !== `file` && source.kind !== `folder`)) {
        return undefined;
    }
    const path = outboxPathOf(source.path);
    if (path === ``) {
        return undefined;
    }
    const itself = inOutbox(trimSlashes(source.path));
    if (source.kind === `file`) {
        const file = outbox.files.find((each) => each.path === path);
        return file === undefined ? undefined : { path, url: file.url, blocked: file.blocked, modifiedAt: file.modifiedAt, itself };
    }
    const inside = outbox.files.filter((each) => each.path.startsWith(`${path}/`));
    if (inside.length === 0) {
        return undefined;
    }
    return {
        path,
        url: outbox.url === undefined ? undefined : `${outbox.url}/${encodePath(path)}/`,
        blocked: undefined,
        modifiedAt: Math.max(...inside.map((each) => each.modifiedAt)),
        itself,
    };
};

/** The forwarded port an app is live on, when it is one. */
export const forwardedPortOf = (source: ShareSource | undefined, ports: readonly PortSummary[] | undefined): PortSummary | undefined =>
    source?.kind === `app` && source.port !== undefined && source.runner === undefined
        ? ports?.find((entry) => entry.port === source.port && entry.forwarded)
        : undefined;
