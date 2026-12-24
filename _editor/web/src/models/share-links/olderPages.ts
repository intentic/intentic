import type { IntenticApi } from "@intentic/extension-api";
import type { SharedConversation } from "@intentic/sandbox-contract/schemas/share";
import type { ShareLink, ShareLinksList, ShareLinkSource } from "@intentic/sandbox-contract/schemas/share-link";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";

// compat(daemon<1.470.0): CONVERSATIONS SHARED LIVE AS PAGES. Such a daemon keeps no link itself: it makes a conversation
// shared from its own address a page, over `share.*`, and lists it nowhere in `shareLinks.*`. Here each page reads as the
// link it later becomes, so the Share dialog and the extensions know one kind; what a page cannot have (a password, a
// date, a count of views) is left unasked where `sharesPages` says so. All of it goes with that floor.

/** The page a link's id stands for, none for a link's own: those are base64url, so never hold a colon. */
const pageOf = ({ id }: { readonly id: string }): string | undefined => /^page:(.+)$/u.exec(id)?.[1];
const PAGE_TITLE_MAX = 80;

type Rpc = IntenticApi["sandbox"]["rpc"];
type Conversation = Extract<ShareLinkSource, { kind: `conversation` }>;

/** Whether the daemon that answered `list` shares a conversation Live as a page: it never says whether it keeps links. */
export const sharesPages = (list: ShareLinksList | undefined): boolean => list !== undefined && list.keepsHere === undefined;

const linkOf = (page: SharedConversation): ShareLink => ({
    id: `page:${page.id}`,
    title: page.title,
    source: { kind: `conversation`, conversationId: page.conversationId, detail: page.detail, turns: page.turns },
    keptBy: `sandbox`,
    access: { kind: `link` },
    url: page.url ?? ``,
    state: `live`,
    createdAt: page.sharedAt,
    updatedAt: page.sharedAt,
    expiresAt: null,
    notify: false,
    bytes: 0,
    files: 1,
    views: 0,
    lastViewedAt: null,
    viewers: [],
});

/**
 * `shareLinks.*` with those pages among its links. Listing them is this window's own read, as whoever may list the links
 * may list these; changing one is `rpc`'s own call, so an extension's is held to what its manifest declares.
 */
export const withPages = ({ share, shareLinks }: Pick<Rpc, `share` | `shareLinks`>): Rpc[`shareLinks`] => ({
    create: shareLinks.create,
    settings: shareLinks.settings,
    list: async () => {
        const list = await shareLinks.list();
        return sharesPages(list) ? { ...list, links: [...list.links, ...(await sandboxRpc.share.list()).shares.map(linkOf)] } : list;
    },
    update: async (input) => {
        const id = pageOf(input);
        return id === undefined ? shareLinks.update(input) : linkOf(await share.update({ id }));
    },
    remove: (input) => {
        const id = pageOf(input);
        return id === undefined ? shareLinks.remove(input) : share.remove({ id });
    },
});

/** An extension's client, its `shareLinks` answering for the pages too. */
export const rpcWithPages = (rpc: Rpc): Rpc => {
    const shareLinks = withPages(rpc);
    return new Proxy(rpc, { get: (target, group, receiver) => (group === `shareLinks` ? shareLinks : Reflect.get(target, group, receiver)) });
};

/** A conversation shared Live on such a daemon. */
export const createPage = async ({ kind: _kind, ...source }: Conversation, title: string): Promise<ShareLink> =>
    linkOf(await sandboxRpc.share.create({ ...source, title: title.slice(0, PAGE_TITLE_MAX) }));
