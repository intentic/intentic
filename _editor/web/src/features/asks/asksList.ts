import type { Ask, AskFacet, ViewBadge } from "@intentic/extension-api";
import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import type { PendingWorkspaceExtension } from "@intentic/sandbox-contract/schemas/extension-updates";
import type { AccessRequest } from "@intentic/sandbox-contract/schemas/members";
import type { Need, NeedKind } from "@intentic/sandbox-contract/schemas/needs";
import { type IconName, isIconName } from "@intentic/ui/icons";
import { t } from "@intentic/ui/i18n";
import type { WaitKind } from "../../models/conversations/panel/pendingAsks";
import { NEED_ICONS } from "../../models/needs/needStatus";
import type { RegisteredAskSource } from "./askSources";

/* EVERYTHING WAITING ON A PERSON'S ANSWER, as one list (docs/architecture/needs.md, "Asks"): what turns are parked on in
   their chats, what agents raised as needs, held automation wakes, people asking for access, extensions waiting to be let
   in, and whatever an extension prepared and may not do unasked (`api.asks`). Each keeps its own way of being answered;
   this only gives them one shape to be filtered, ordered and counted by. Pure: no store, no Vue. */

// The filters, in the order the page lists them.
export const ASK_FACETS: readonly AskFacet[] = [`questions`, `connections`, `actions`, `queued`, `people`, `sandbox`];

// Which filter a need is listed under, by what it asks for.
const NEED_FACETS = {
    capability: `connections`,
    secret: `connections`,
    release: `connections`,
    grant: `connections`,
    deploy: `connections`,
    "phone-rules": `connections`,
    queued: `queued`,
    asked: `actions`,
    contact: `people`,
    "contact-pair": `people`,
    route: `people`,
    redirect: `people`,
    environment: `sandbox`,
    automation: `sandbox`,
    instruction: `sandbox`,
    claim: `sandbox`,
    "host-power": `sandbox`,
    "wsl-memory": `sandbox`,
} as const satisfies Record<NeedKind, AskFacet>;

// The one question every line answers first: is an agent standing still until this is answered, or can it wait.
export type AskGroup = `blocking` | `waiting`;

interface AskFacts {
    // Unique across sources (`need:…`, `chat:…`): the open line and the address hold it.
    readonly key: string;
    readonly facet: AskFacet;
    readonly icon: IconName;
    // A brand slug drawn as that platform's mark instead of `icon` (an extension's post).
    readonly logo?: string | undefined;
    // What kind of thing it is, in a word, before its title; absent where the title already says it.
    readonly kind?: string | undefined;
    readonly title: string;
    // Who asked, or where it goes: the conversation, the extension's own words.
    readonly context?: string | undefined;
    readonly since?: number | undefined;
    readonly group: AskGroup;
    // It already tried and broke, and waits on a person to retry or drop it.
    readonly broken?: boolean | undefined;
    // Counted on the Asks tile. An ask a conversation raised is not: the Agents tile counts its card, and a second number
    // for the same wait is the duplicate that took the Needs you tile off the rail (2026-10-12).
    readonly counted: boolean;
}

export type AskItem =
    | (AskFacts & { readonly source: `need`; readonly need: Need })
    | (AskFacts & { readonly source: `chat`; readonly agentId: string; readonly waits: WaitKind })
    | (AskFacts & { readonly source: `wake`; readonly wake: AutomationApproval })
    | (AskFacts & { readonly source: `access`; readonly request: AccessRequest })
    | (AskFacts & { readonly source: `install`; readonly extension: PendingWorkspaceExtension })
    | (AskFacts & { readonly source: `extension`; readonly entry: RegisteredAskSource; readonly ask: Ask });

/** A conversation as a line names it: its title, and whether a turn is running in it now. */
export interface AskConversation {
    readonly title: string;
    readonly running: boolean;
}

// A need stops its conversation only once nothing else is running there and nobody has said yes yet: one still running
// carries on beside it, and a yes being carried out (`working`) waits on nobody.
export const needItem = (need: Need, conversation: AskConversation | undefined): AskItem => ({
    source: `need`,
    need,
    key: `need:${need.id}`,
    facet: NEED_FACETS[need.subject.kind],
    icon: NEED_ICONS[need.subject.kind],
    title: need.title,
    context: conversation?.title,
    since: need.createdAt,
    group: conversation !== undefined && !conversation.running && need.status === `open` ? `blocking` : `waiting`,
    counted: false,
});

// A turn parked in its chat on a person, by what the agents list says it waits on: nothing moves there until the answer.
export const chatItem = (agent: { readonly id: string; readonly title: string; readonly since: number }, waits: WaitKind): AskItem => ({
    source: `chat`,
    agentId: agent.id,
    waits,
    key: `chat:${agent.id}`,
    facet: `questions`,
    icon: waits === `plan` ? `list-check` : waits === `question` ? `comments` : waits === `permission` ? `shield` : `exclamation-circle`,
    title: agent.title,
    since: agent.since,
    group: `blocking`,
    counted: false,
});

// A held wake with no countdown: the automation fired and waits for a yes before it starts a conversation. The board
// draws it as a card, and the Agents tile counts it.
export const wakeItem = (wake: AutomationApproval): AskItem => ({
    source: `wake`,
    wake,
    key: `wake:${wake.id}`,
    facet: `actions`,
    icon: `automations`,
    kind: t(`asks.kind.automation`),
    title: wake.title ?? wake.automationId,
    context: wake.automationId,
    since: wake.createdAt,
    group: `waiting`,
    counted: false,
});

// A person who asked the owner for more than they have, from where they were refused.
export const accessItem = (request: AccessRequest, wants: string): AskItem => ({
    source: `access`,
    request,
    key: `access:${request.email}`,
    facet: `people`,
    icon: `user`,
    kind: wants,
    title: request.email,
    context: request.place,
    since: request.at,
    group: `waiting`,
    counted: true,
});

// An extension written in this workspace that runs nothing until a maintainer says yes to what it asks for.
export const installItem = (extension: PendingWorkspaceExtension): AskItem => ({
    source: `install`,
    extension,
    key: `install:${extension.id}`,
    facet: `sandbox`,
    icon: `extensions`,
    kind: t(`asks.kind.extension`),
    title: extension.id,
    context: extension.approvedBefore ? t(`asks.install.more`) : t(`asks.install.first`),
    group: `waiting`,
    counted: true,
});

// An extension's own ask, in its own words; its glyph is the ask's where the host knows it.
export const extensionItem = (entry: RegisteredAskSource, ask: Ask): AskItem => ({
    source: `extension`,
    entry,
    ask,
    key: `ext:${entry.owner}:${entry.source.view}:${ask.id}`,
    facet: ask.facet,
    icon: ask.icon !== undefined && isIconName(ask.icon) ? ask.icon : `check-square`,
    logo: ask.logo,
    kind: ask.kind,
    title: ask.title,
    context: ask.context,
    since: ask.since,
    group: `waiting`,
    broken: ask.broken === true,
    counted: true,
});

// What has waited longest leads, a broken one ahead of everything in its group since it already tried and stopped; one
// that never said when sorts last rather than first on a 0.
const byUrgency = (left: AskItem, right: AskItem): number =>
    Number(right.broken === true) - Number(left.broken === true) ||
    (left.since ?? Number.MAX_SAFE_INTEGER) - (right.since ?? Number.MAX_SAFE_INTEGER);

export interface AskSection {
    readonly group: AskGroup;
    readonly items: readonly AskItem[];
}

/** Blocking first, then the rest; an empty group draws no heading. */
export const askSections = (items: readonly AskItem[]): readonly AskSection[] =>
    ([`blocking`, `waiting`] as const)
        .map((group) => ({ group, items: items.filter((item) => item.group === group).toSorted(byUrgency) }))
        .filter((section) => section.items.length > 0);

/** The order the list is read in, for "answer this, then the next one". */
export const askOrder = (items: readonly AskItem[]): readonly AskItem[] => askSections(items).flatMap((section) => section.items);

/**
 * Where the open line goes when it leaves (answered, withdrawn): the one that took its place in the order, else the one
 * before it, else nothing. `before` is the order the reader was looking at.
 */
export const nextAfter = (before: readonly AskItem[], after: readonly AskItem[], gone: string): string | undefined => {
    const at = before.findIndex((item) => item.key === gone);
    const still = new Set(after.map((item) => item.key));
    const following = before.slice(at + 1).find((item) => still.has(item.key));
    const preceding = before
        .slice(0, Math.max(at, 0))
        .toReversed()
        .find((item) => still.has(item.key));
    return (following ?? preceding)?.key;
};

export interface FacetTally {
    readonly facet: AskFacet;
    readonly total: number;
    // An agent stands still on one of them.
    readonly blocking: boolean;
    readonly broken: boolean;
}

/** Each filter that has anything in it, in the page's order. */
export const facetTallies = (items: readonly AskItem[]): FacetTally[] =>
    ASK_FACETS.flatMap((facet) => {
        const held = items.filter((item) => item.facet === facet);
        return held.length === 0
            ? []
            : [
                  {
                      facet,
                      total: held.length,
                      blocking: held.some((item) => item.group === `blocking`),
                      broken: held.some((item) => item.broken === true),
                  },
              ];
    });

/**
 * The tile's badge: the asks no other tile counts (an extension's, a person's, an extension waiting), in danger's tone
 * while one already broke. Asks a conversation raised are listed on the page and counted on the Agents tile only.
 */
export const asksBadgeOf = (items: readonly AskItem[], words: (count: number) => string): ViewBadge | undefined => {
    const counted = items.filter((item) => item.counted);
    if (counted.length === 0) {
        return undefined;
    }
    return { count: counted.length, tone: counted.some((item) => item.broken === true) ? `danger` : `info`, tooltip: words(counted.length) };
};
