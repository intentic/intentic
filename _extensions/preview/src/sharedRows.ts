import type { PortSummary } from "@intentic/sandbox-contract/schemas/ports";
import type { PublicList } from "@intentic/sandbox-contract/schemas/public";
import type { SharedConversation } from "@intentic/sandbox-contract/schemas/share";
import type { ShareLink, ShareLinksList } from "./useShareLinks";

// EVERYTHING SHARED, AS ONE LIST (2026-12-19). The editor's one Share dialog shares a thing Live, from this sandbox, or as
// a Snapshot the platform keeps; this is the Shared tab's list of both, one row each, newest first:
// - a snapshot link (shareLinks), of a file, a folder or a conversation;
// - a conversation's page in `public/` (share);
// - what sits in `public/` (public), one row per entry at its top, a folder's files counted under it;
// - an app's forwarded port (ports), which has no date and is live now, so it leads.
// Pure, so the merge is tested without a mount (sharedRows.test.ts).

export type SharedHow = `live` | `snapshot`;

/** One entry at the top of `public/`: a file, or a folder and everything under it. */
export interface OutboxEntry {
    readonly path: string;
    readonly folder: boolean;
    /** Its address: the file's own, or the folder's, which serves its index. */
    readonly url: string | undefined;
    readonly files: number;
    readonly bytes: number;
    readonly modifiedAt: number;
    /** The files under it the outbox holds but does not serve, with why. */
    readonly blocked: readonly { readonly path: string; readonly why: string }[];
}

export type SharedRow =
    | { readonly kind: `link`; readonly key: string; readonly at: number; readonly link: ShareLink }
    | { readonly kind: `page`; readonly key: string; readonly at: number; readonly page: SharedConversation }
    | { readonly kind: `outbox`; readonly key: string; readonly at: number; readonly entry: OutboxEntry }
    | { readonly kind: `app`; readonly key: string; readonly at: number; readonly port: PortSummary };

export const howOf = (row: SharedRow): SharedHow => (row.kind === `link` ? `snapshot` : `live`);

const encodePath = (path: string): string => path.split(`/`).map(encodeURIComponent).join(`/`);

/** `public/`'s files gathered under the entries at its top, newest first. */
export const outboxEntries = (outbox: PublicList): OutboxEntry[] => {
    const entries = new Map<string, { files: PublicList[`files`][number][]; folder: boolean }>();
    for (const file of outbox.files) {
        const cut = file.path.indexOf(`/`);
        const top = cut === -1 ? file.path : file.path.slice(0, cut);
        const entry = entries.get(top) ?? { files: [], folder: cut !== -1 };
        entry.files.push(file);
        entries.set(top, entry);
    }
    return [...entries].map(([path, { files, folder }]) => ({
        path,
        folder,
        url: folder ? (outbox.url === undefined ? undefined : `${outbox.url}/${encodePath(path)}/`) : files[0]?.url,
        files: files.length,
        bytes: files.reduce((sum, file) => sum + file.size, 0),
        modifiedAt: Math.max(...files.map((file) => file.modifiedAt)),
        blocked: files.flatMap((file) => (file.blocked === undefined ? [] : [{ path: file.path, why: file.blocked }])),
    }));
};

export interface SharedReads {
    readonly links: ShareLinksList | undefined;
    readonly pages: readonly SharedConversation[] | undefined;
    readonly outbox: PublicList | undefined;
    readonly ports: readonly PortSummary[] | undefined;
}

export const sharedRows = ({ links, pages, outbox, ports }: SharedReads): SharedRow[] => {
    const rows: SharedRow[] = [
        ...(links?.links ?? []).filter((link) => link.state !== `removed`).map((link): SharedRow => ({ kind: `link`, key: `link:${link.id}`, at: link.createdAt, link })),
        ...(pages ?? []).map((page): SharedRow => ({ kind: `page`, key: `page:${page.id}`, at: page.sharedAt, page })),
        ...(outbox === undefined ? [] : outboxEntries(outbox)).map((entry): SharedRow => ({ kind: `outbox`, key: `outbox:${entry.path}`, at: entry.modifiedAt, entry })),
        ...(ports ?? [])
            .filter((port) => port.forwarded)
            .map((port): SharedRow => ({ kind: `app`, key: `app:${port.port}`, at: Number.MAX_SAFE_INTEGER, port })),
    ];
    return rows.sort((a, b) => b.at - a.at);
};

/** What a row's address is, when it has one to copy. */
export const urlOf = (row: SharedRow): string | undefined => {
    switch (row.kind) {
        case `link`:
            return row.link.state === `expired` || row.link.state === `removed` ? undefined : row.link.url;
        case `page`:
            return row.page.url;
        case `outbox`:
            return row.entry.url;
        default:
            return row.port.previewUrl;
    }
};

/** What Update takes again: a snapshot's copy, a page's turns. A copy in `public/` is the thing itself, an app is live. */
export const updatable = (row: SharedRow): boolean => (row.kind === `link` ? row.link.state !== `held` : row.kind === `page`);
