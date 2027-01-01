import type { Ask } from "@intentic/extension-api";
import type { PendingWorkspaceExtension } from "@intentic/sandbox-contract/schemas/extension-updates";
import type { AccessRequest } from "@intentic/sandbox-contract/schemas/members";
import { page, type PageLink } from "@intentic/sandbox-contract/app-routes";
import { type IconName, isIconName } from "@intentic/ui/icons";
import { holdsTerm } from "../../models/fleet/board/holdsTerm";
import { accessReviewLink } from "../../models/sandbox/sandboxNav";
import type { RegisteredAskSource } from "./askSources";

/* WHAT WAITS ON A PERSON AND IS NO CHAT'S, as cards of the board's Attention lane: something an extension prepared and may
   not do unasked (a post, an action, a hook set), a person asking for access, an extension waiting to be let in. What a chat
   asks is on that chat's own card and never repeated here. Pure: no store, no Vue. */

interface AskFacts {
    // Unique across sources: the operations ledger files a press under it.
    readonly key: string;
    readonly icon: IconName;
    // A brand slug drawn as that platform's mark instead of `icon` (an extension's post).
    readonly logo?: string | undefined;
    // What kind of thing it is, in a word or two.
    readonly kind: string;
    readonly title: string;
    // Where it comes from or goes.
    readonly context?: string | undefined;
    readonly since?: number | undefined;
    // It already tried and broke, and waits on a person to retry or drop it.
    readonly broken?: boolean | undefined;
}

export type BoardAsk =
    | (AskFacts & { readonly source: `access`; readonly request: AccessRequest })
    | (AskFacts & { readonly source: `install`; readonly extension: PendingWorkspaceExtension })
    | (AskFacts & { readonly source: `extension`; readonly entry: RegisteredAskSource; readonly ask: Ask });

// A person who asked the owner for more than they have, from where they were refused; `wants` says what.
export const accessAsk = (request: AccessRequest, wants: string): BoardAsk => ({
    source: `access`,
    request,
    key: `access:${request.email}`,
    icon: `user`,
    kind: wants,
    title: request.email,
    context: request.place,
    since: request.at,
});

// An extension written in this workspace that runs nothing until a maintainer says yes to what it asks for.
export const installAsk = (extension: PendingWorkspaceExtension, words: { readonly kind: string; readonly context: string }): BoardAsk => ({
    source: `install`,
    extension,
    key: `install:${extension.id}`,
    icon: `extensions`,
    kind: words.kind,
    title: extension.id,
    context: words.context,
});

// An extension's own ask, in its own words; its glyph is the ask's where the host knows it.
export const extensionAsk = (entry: RegisteredAskSource, ask: Ask): BoardAsk => ({
    source: `extension`,
    entry,
    ask,
    key: [`ext`, entry.owner, ...(entry.source.view === undefined ? [] : [entry.source.view]), ask.id].join(`:`),
    icon: ask.icon !== undefined && isIconName(ask.icon) ? ask.icon : `check-square`,
    logo: ask.logo,
    kind: ask.kind,
    title: ask.title,
    context: ask.context,
    since: ask.since,
    broken: ask.broken === true,
});

/** The page a person's request or an extension's powers are answered on; none for an extension's own ask, read on its card. */
export const askLink = (ask: BoardAsk): PageLink | undefined => {
    switch (ask.source) {
        case `access`:
            return accessReviewLink(ask.request.email, ask.request.want);
        case `install`:
            return page.sandboxSettings(`extensions`, { query: { ext: ask.extension.id } });
        case `extension`:
            return undefined;
    }
};

/** What broke first, since it already tried and stopped, then what waited longest; one that never said when goes last. */
export const askOrder = (asks: readonly BoardAsk[]): readonly BoardAsk[] =>
    asks.toSorted(
        (left, right) =>
            Number(right.broken === true) - Number(left.broken === true) || (left.since ?? Number.MAX_SAFE_INTEGER) - (right.since ?? Number.MAX_SAFE_INTEGER),
    );

const AT_REST = 3;
/** How many of the asks stand at rest, the others behind a press. One over the few stands too: a press to see one card is
 *  longer than the card. */
export const asksAtRest = (count: number): number => (count > AT_REST + 1 ? AT_REST : count);

/** Whether an ask answers the board's search, by what its card shows and what it opens to. */
export const askMatches = (ask: BoardAsk, needle: string, matchCase: boolean): boolean =>
    [ask.title, ask.kind, ask.context ?? ``, ask.source === `extension` ? (ask.ask.body ?? ``) : ``].some((text) => holdsTerm(text, needle, matchCase));
