import type { Disposable, InboxFacet, InboxFinding, InboxSource, ViewBadge } from "@intentic/extension-api";
import { shallowRef } from "vue";

/* THE INBOX'S SOURCES (2026-12-19): what each extension handed `api.inbox.register`, and the one reading of them every
   surface shares, the Inbox page, its tile's badge and the rail that hides each source's own view. Pure but for the
   registry, so the order rows take and the count the tile wears are tested here rather than in a component. */

export interface RegisteredInboxSource {
    // The extension's id, as views are owned (registry.ts).
    readonly owner: string;
    readonly source: InboxSource;
}

// allow(module-state): the sources the extensions registered, retired by whoever registered them, like the view registry
const registered = shallowRef<readonly RegisteredInboxSource[]>([]);

/** A source joins the Inbox; registering one view's source again replaces it, as a view's registration does. */
export const registerInboxSource = (owner: string, source: InboxSource): Disposable => {
    const entry: RegisteredInboxSource = { owner, source };
    const others = registered.value.filter((existing) => !(existing.owner === owner && existing.source.view === source.view));
    registered.value = [...others, entry];
    return {
        dispose: (): void => {
            registered.value = registered.value.filter((existing) => existing !== entry);
        },
    };
};

export const inboxSources = (): readonly RegisteredInboxSource[] => registered.value;

/** Whether a view is a source's detail, reached from the Inbox's rows rather than a tile of its own. Reactive. */
export const inboxClaims = (owner: string, view: string): boolean => registered.value.some((entry) => entry.owner === owner && entry.source.view === view);

// The facets in the order the page lists them: what the owner's own users hit first, then the forges, CI, PostHog, and
// what other sandboxes reported.
export const INBOX_FACETS: readonly InboxFacet[] = [`users`, `forge`, `ci`, `posthog`, `sandboxes`];

// Where a row's Fix press runs in the operations ledger, one run per row key under it: the row spins on its own run, the
// page's strip says the newest refusal.
export const INBOX_FIXES = `inbox/fix`;

export interface InboxRow {
    // Unique across sources: the owner, the source's view and the finding's id.
    readonly key: string;
    readonly owner: string;
    readonly source: InboxSource;
    readonly finding: InboxFinding;
}

const MOVE_RANK = { you: 0, agent: 1, others: 2 } as const;
const SEVERITY_RANK = { danger: 0, warning: 1, info: 2 } as const;

// A source whose read throws costs its own rows, not the page: the same containment a view's badge gets.
const findingsOf = (entry: RegisteredInboxSource): readonly InboxFinding[] => {
    try {
        return entry.source.findings();
    } catch (error) {
        console.error(`extension ${entry.owner}: inbox findings() failed`, error);
        return [];
    }
};

/** Every source's findings as one list: whose move first (the reader's, an agent's, others'), then how bad, then newest. */
export const inboxRowsOf = (entries: readonly RegisteredInboxSource[]): InboxRow[] =>
    entries
        .flatMap((entry) =>
            findingsOf(entry).map((finding) => ({ key: `${entry.owner}\n${entry.source.view}\n${finding.id}`, owner: entry.owner, source: entry.source, finding })),
        )
        .toSorted(
            (left, right) =>
                MOVE_RANK[left.finding.move] - MOVE_RANK[right.finding.move] ||
                SEVERITY_RANK[left.finding.severity] - SEVERITY_RANK[right.finding.severity] ||
                (right.finding.since ?? 0) - (left.finding.since ?? 0),
        );

export interface FacetTally {
    readonly facet: InboxFacet;
    // Whose move is the reader's.
    readonly owed: number;
    readonly total: number;
    // Something the reader owes is a breakage nobody is on.
    readonly danger: boolean;
}

/** Each facet that has anything in it, in the page's order, with what it owes the reader. */
export const facetTallies = (rows: readonly InboxRow[]): FacetTally[] =>
    INBOX_FACETS.flatMap((facet) => {
        const held = rows.filter((row) => row.finding.facet === facet);
        if (held.length === 0) {
            return [];
        }
        const owed = held.filter((row) => row.finding.move === `you`);
        return [{ facet, owed: owed.length, total: held.length, danger: owed.some((row) => row.finding.severity === `danger`) }];
    });

export interface InboxBadgeWords {
    readonly owed: (count: number) => string;
    readonly working: (count: number) => string;
}

/**
 * The tile's badge: how many findings are the reader's move, toned by the worst of them, and the agents on the rest as
 * its running mark. Viewing never clears it, and an agent at work is never counted: the rule every source counted by.
 */
export const inboxBadgeOf = (rows: readonly InboxRow[], words: InboxBadgeWords): ViewBadge | undefined => {
    const owed = rows.filter((row) => row.finding.move === `you`);
    const working = rows.filter((row) => row.finding.move === `agent`).length;
    const running = working === 0 ? undefined : words.working(working);
    if (owed.length === 0) {
        return running === undefined ? undefined : { running };
    }
    const tone = owed.some((row) => row.finding.severity === `danger`) ? `danger` : owed.some((row) => row.finding.severity === `warning`) ? `warning` : `info`;
    const badge: ViewBadge = { count: owed.length, tone, tooltip: words.owed(owed.length) };
    return running === undefined ? badge : { ...badge, running };
};
