import type { ViewBadge } from "@intentic/extension-api";
import { type ApprovalsList, beingFixed, blockedGroups, type HookRequests } from "@intentic/sandbox-contract/schemas/approvals";
import { waitingHooksOf } from "../useHookRequests";
import { t } from "../i18n.js";

// What this queue owes a person, as the tile's badge: a proposal owing a yes, a failure nobody is on the cause of, a run stopped on
// something only they can clear (once for all it stopped), a hook set owing a yes or a no, and a record that could not be
// read. Held wakes are not counted: the board draws each as a card and the Agents tile counts it, so a second number here
// would be the same wait twice. Pure, so the rule is tested without a host.

// The two reads the badge is built from, as the poll last saw them. Absent hooks: not a maintainer's, or not read.
export interface QueueSnapshot {
    readonly list?: ApprovalsList | undefined;
    readonly hooks?: HookRequests | undefined;
}

// One kind of thing owed: how many, how the tooltip says it, and whether it is something that already broke.
interface Owed {
    readonly count: number;
    readonly words: (count: number) => string;
    readonly broke?: boolean;
}

// As the page's sections run: what an approved item is stopped on, what already broke, then what waits for a first yes.
const owedOf = ({ list, hooks }: QueueSnapshot): readonly Owed[] => {
    const approvals = list?.approvals ?? [];
    return [
        { count: blockedGroups(approvals).length, words: (count) => t(`owed.blocked`, { count }, count) },
        { count: approvals.filter((item) => item.status === `failed` && !beingFixed(item, list?.fixes)).length, words: (count) => t(`owed.failed`, { count }, count), broke: true },
        { count: list?.invalid.length ?? 0, words: (count) => t(`owed.unreadable`, { count }, count), broke: true },
        // An unreadable hook record is one thing owed, whatever it held: with it unread, no workspace hook runs at all.
        { count: hooks?.ledgerUnreadable === true ? 1 : 0, words: () => t(`owed.ledger`), broke: true },
        { count: approvals.filter((item) => item.status === `proposed`).length, words: (count) => t(`owed.proposed`, { count }, count) },
        { count: waitingHooksOf(hooks).length, words: (count) => t(`owed.hooks`, { count }, count) },
    ];
};

export const owedBadge = (snapshot: QueueSnapshot | undefined): ViewBadge | undefined => {
    const owed = owedOf(snapshot ?? {}).filter(({ count }) => count > 0);
    if (owed.length === 0) {
        return undefined;
    }
    return {
        count: owed.reduce((sum, { count }) => sum + count, 0),
        tone: owed.some(({ broke }) => broke === true) ? `danger` : `warning`,
        tooltip: owed.map(({ count, words }) => words(count)).join(` · `),
    };
};
