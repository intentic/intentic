import type { SharedConversation } from "@intentic/sandbox-contract/schemas/share";
import type { ShareLink, ShareLinkSource } from "@intentic/sandbox-contract/schemas/share-link";

// What a file, folder or conversation is shared as already, so the Share dialog can show those links where a new one is
// made and take one down there (2026-12-15: stopping a share was only on Sandbox ▸ Public, which nobody finds from Share).
// A link made on the platform and a page in `public/` alike, newest first; a link already removed is not one.

export interface SharedAlready {
    readonly kind: `link` | `page`;
    readonly id: string;
    readonly title: string;
    readonly url: string | undefined;
    readonly at: number;
}

const sameSource = (a: ShareLinkSource, b: ShareLinkSource): boolean =>
    a.kind === `conversation` ? b.kind === `conversation` && a.conversationId === b.conversationId : b.kind === a.kind && b.path === a.path;

export const sharedAlready = (
    source: ShareLinkSource | undefined,
    links: readonly ShareLink[] | undefined,
    pages: readonly SharedConversation[] | undefined,
): readonly SharedAlready[] => {
    if (source === undefined) {
        return [];
    }
    const asLinks = (links ?? [])
        .filter((link) => link.state !== `removed` && sameSource(link.source, source))
        .map((link): SharedAlready => ({ kind: `link`, id: link.id, title: link.title, url: link.url, at: link.createdAt }));
    const asPages =
        source.kind === `conversation`
            ? (pages ?? [])
                  .filter((share) => share.conversationId === source.conversationId)
                  .map((share): SharedAlready => ({ kind: `page`, id: share.id, title: share.title, url: share.url, at: share.sharedAt }))
            : [];
    return [...asLinks, ...asPages].sort((a, b) => b.at - a.at);
};
