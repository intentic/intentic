import type { InboxFinding, InboxSource, ViewBadge } from "@intentic/extension-api";
import { timeAgo } from "@intentic/ui";
import { type RegisteredSource, rowsOf, viewSources } from "../../workbench/views/viewSources";

/* THE INBOX'S SOURCES (2026-12-19): what each extension handed `api.inbox.register`, and the one reading of them every
   surface shares, the Inbox page, the count each of its places wears, the board's card of what waits on the reader
   (owedFindings.ts) and the rail that hides each source's own view. Pure but for the registry, so the order rows take and
   what is counted are tested here rather than in a component. */

// the sources the extensions registered, retired by whoever registered them, like the view registry
export const { register: registerInboxSource, all: inboxSources, claims: inboxClaims } = viewSources<InboxSource>();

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

/** Every source's findings as one list: whose move first (the reader's, an agent's, others'), then how bad, then newest. */
export const inboxRowsOf = (entries: readonly RegisteredSource<InboxSource>[]): InboxRow[] =>
    entries
        .flatMap((entry) =>
            rowsOf(entry, (source) => source.findings()).map((finding) => ({ key: `${entry.owner}\n${entry.source.view}\n${finding.id}`, owner: entry.owner, source: entry.source, finding })),
        )
        .toSorted(
            (left, right) =>
                MOVE_RANK[left.finding.move] - MOVE_RANK[right.finding.move] ||
                SEVERITY_RANK[left.finding.severity] - SEVERITY_RANK[right.finding.severity] ||
                (right.finding.since ?? 0) - (left.finding.since ?? 0),
        );

// How the page groups them: by whose move it is, with what a landed fix only has to clear on its own, after the agents
// still at work and before what waits on others.
const SECTIONS = [`you`, `agent`, `clearing`, `others`] as const;
export type InboxSection = (typeof SECTIONS)[number];

const sectionOf = ({ finding }: InboxRow): InboxSection => (finding.clearing === true && finding.move !== `you` ? `clearing` : finding.move);

/** The rows by section, in the page's order; one with none is left out. */
export const inboxSectionsOf = (rows: readonly InboxRow[]): { readonly id: InboxSection; readonly rows: readonly InboxRow[] }[] =>
    SECTIONS.map((id) => ({ id, rows: rows.filter((row) => sectionOf(row) === id) })).filter((section) => section.rows.length > 0);

/** The one line under a finding's title. The step an agent left is not on it: that is read whole, under the line. */
export const findingAbout = ({ where, ref, owes, outcome, since }: InboxFinding, now: number, agent?: string): string =>
    [where, ref, agent, outcome?.step === undefined ? owes : undefined, since === undefined ? undefined : timeAgo(since, { now, days: true })]
        .filter((part) => part !== undefined && part !== ``)
        .join(` · `);

/**
 * How many of these are the reader's move, toned by the worst of them: what a place of the Inbox wears. Viewing never
 * clears it, and an agent at work is never counted. The Inbox's own tile wears none since 2026-12-31: what waits on the
 * reader stands on the board (owedFindings.ts), and a second count of it was a second place to look.
 */
export const owedBadgeOf = (rows: readonly InboxRow[], words: (count: number) => string): ViewBadge | undefined => {
    const owed = rows.filter((row) => row.finding.move === `you`);
    if (owed.length === 0) {
        return undefined;
    }
    const tone = owed.some((row) => row.finding.severity === `danger`) ? `danger` : owed.some((row) => row.finding.severity === `warning`) ? `warning` : `info`;
    return { count: owed.length, tone, tooltip: words(owed.length) };
};
