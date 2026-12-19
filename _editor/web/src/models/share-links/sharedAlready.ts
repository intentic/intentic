import type { PortSummary } from "@intentic/sandbox-contract/schemas/ports";
import type { PublicList } from "@intentic/sandbox-contract/schemas/public";
import type { SharedConversation } from "@intentic/sandbox-contract/schemas/share";
import type { ShareLink, ShareLinkAccess } from "@intentic/sandbox-contract/schemas/share-link";
import { forwardedPortOf, outboxEntryOf, type ShareHow, type ShareSource } from "./shareHow";

// What a file, folder, conversation or app is shared as already, so the Share dialog can show those shares where a new
// one is made, update one, and take one down there (2026-12-15: stopping a share was only on Sandbox ▸ Public, which
// nobody finds from Share). Snapshots (links the platform keeps) and Live shares (a page or a copy in `public/`, a
// forwarded port) alike, newest first; a link already removed is not one.

export interface SharedAlready {
    /** link: a snapshot. page: a conversation's page in `public/`. outbox: a copy in `public/`. port: an app's forwarded port. */
    readonly kind: `link` | `page` | `outbox` | `port`;
    /** The link's or page's id, the outbox path, the port number. */
    readonly id: string;
    readonly title: string;
    readonly url: string | undefined;
    readonly at: number;
    /** A snapshot's access, which the row names. */
    readonly access?: ShareLinkAccess | undefined;
    /** Why the outbox holds it but does not serve it. */
    readonly blocked?: string | undefined;
    /** Whether Update has something to take again: never for an app, nor for what sits in `public/` itself. */
    readonly updatable: boolean;
}

export const howOf = (row: Pick<SharedAlready, `kind`>): ShareHow => (row.kind === `link` ? `snapshot` : `live`);

const sameSource = (a: ShareSource, b: ShareLink[`source`]): boolean =>
    a.kind === `conversation` ? b.kind === `conversation` && a.conversationId === b.conversationId : b.kind === a.kind && `path` in a && b.path === a.path;

/** What else is known of a source beside its snapshots: the outbox and the forwarded ports, each where it was read. */
export interface LiveReads {
    readonly pages?: readonly SharedConversation[] | undefined;
    readonly outbox?: PublicList | undefined;
    readonly ports?: readonly PortSummary[] | undefined;
}

export const sharedAlready = (source: ShareSource | undefined, links: readonly ShareLink[] | undefined, live: LiveReads = {}): readonly SharedAlready[] => {
    if (source === undefined) {
        return [];
    }
    const rows: SharedAlready[] =
        source.kind === `app`
            ? []
            : (links ?? [])
                  .filter((link) => link.state !== `removed` && sameSource(source, link.source))
                  .map((link) => ({ kind: `link`, id: link.id, title: link.title, url: link.url, at: link.createdAt, access: link.access, updatable: link.state !== `held` }));
    if (source.kind === `conversation`) {
        for (const share of live.pages ?? []) {
            if (share.conversationId === source.conversationId) {
                rows.push({ kind: `page`, id: share.id, title: share.title, url: share.url, at: share.sharedAt, updatable: true });
            }
        }
    }
    const entry = outboxEntryOf(source, live.outbox);
    if (entry !== undefined) {
        rows.push({ kind: `outbox`, id: entry.path, title: entry.path, url: entry.url, at: entry.modifiedAt, blocked: entry.blocked, updatable: !entry.itself });
    }
    const port = forwardedPortOf(source, live.ports);
    if (port !== undefined) {
        // A port has no date of its own: it is live now, so it heads the list.
        rows.push({ kind: `port`, id: String(port.port), title: port.title, url: port.previewUrl, at: Number.MAX_SAFE_INTEGER, updatable: false });
    }
    return rows.sort((a, b) => b.at - a.at);
};
