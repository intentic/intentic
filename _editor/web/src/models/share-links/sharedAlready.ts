import type { PortSummary } from "@intentic/sandbox-contract/schemas/ports";
import type { PublicList } from "@intentic/sandbox-contract/schemas/public";
import type { ShareLink, ShareLinkAccess } from "@intentic/sandbox-contract/schemas/share-link";
import { forwardedPortOf, outboxEntryOf, type ShareHow, type ShareSource } from "./shareHow";

// What a file, folder, conversation or app is shared as already, so the Share dialog can show those shares where a new
// one is made, update one, and take one down there (2026-12-15: stopping a share was only on Sandbox ▸ Public, which
// nobody finds from Share). Shared links and what else is Live (a copy in `public/`, a forwarded port) alike, newest
// first; a link already removed is not one.

export interface SharedAlready {
    /** outbox: a copy in `public/`. port: an app's forwarded port. */
    readonly kind: `link` | `outbox` | `port`;
    readonly how: ShareHow;
    /** The link's id, the outbox path, the port number. */
    readonly id: string;
    readonly title: string;
    readonly url: string | undefined;
    readonly at: number;
    /** A link's access, which the row names. */
    readonly access?: ShareLinkAccess | undefined;
    /** Why the outbox holds it but does not serve it. */
    readonly blocked?: string | undefined;
    /** Whether Update has something to take again: never for an app, nor for what sits in `public/` itself. */
    readonly updatable: boolean;
}

/** A link the platform keeps is a Snapshot; one this sandbox keeps itself is Live. */
export const howOf = (link: Pick<ShareLink, `keptBy`>): ShareHow => (link.keptBy === `sandbox` ? `live` : `snapshot`);

const sameSource = (a: ShareSource, b: ShareLink[`source`]): boolean =>
    a.kind === `conversation` ? b.kind === `conversation` && a.conversationId === b.conversationId : b.kind === a.kind && `path` in a && b.path === a.path;

/** What else is known of a source beside its links: the outbox and the forwarded ports, each where it was read. */
export interface LiveReads {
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
                  .map((link) => ({
                      kind: `link`,
                      how: howOf(link),
                      id: link.id,
                      title: link.title,
                      url: link.url,
                      at: link.createdAt,
                      access: link.access,
                      updatable: link.state !== `held`,
                  }));
    const entry = outboxEntryOf(source, live.outbox);
    if (entry !== undefined) {
        rows.push({ kind: `outbox`, how: `live`, id: entry.path, title: entry.path, url: entry.url, at: entry.modifiedAt, blocked: entry.blocked, updatable: !entry.itself });
    }
    const port = forwardedPortOf(source, live.ports);
    if (port !== undefined) {
        // A port has no date of its own: it is live now, so it heads the list.
        rows.push({ kind: `port`, how: `live`, id: String(port.port), title: port.title, url: port.previewUrl, at: Number.MAX_SAFE_INTEGER, updatable: false });
    }
    return rows.sort((a, b) => b.at - a.at);
};
