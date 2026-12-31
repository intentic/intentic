import { holdsTerm } from "../../models/fleet/board/holdsTerm";
import type { InboxRow } from "./inboxSources";

/* THE FINDINGS THAT WAIT ON THE READER, for what the board's Attention lane draws of them (2026-12-31): one card of those
   that need them, and a folded panel of those that can wait (inboxSources.canWait). Until then they were counted on the
   Inbox's tile alone, so the work nobody would start was the one kind the board did not show. The Inbox still lists every
   finding, whoever's move it is. Pure: no store, no Vue. */

/** What the board shows already, each by its conversation. */
export interface AlreadyOnBoard {
    /** Found, and waiting for the night's agents: a draft of Up next. */
    readonly tonight: ReadonlySet<string>;
    /** An agent whose own card asks the reader something. */
    readonly asking: ReadonlySet<string>;
}

/** The reader's move and drawn nowhere else on the board, in the Inbox's order. */
export const owedFindings = (rows: readonly InboxRow[], { tonight, asking }: AlreadyOnBoard): readonly InboxRow[] =>
    rows.filter(
        ({ finding: { move, startsAs, agent } }) =>
            move === `you` && !(startsAs !== undefined && tonight.has(startsAs)) && !(agent !== undefined && asking.has(agent.conversationId)),
    );

/** Whether a finding answers the board's search, by what its row shows. */
export const findingMatches = ({ finding: { title, where, ref, owes, outcome } }: InboxRow, needle: string, matchCase: boolean): boolean =>
    [title, where, ref, owes, outcome?.step].some((text) => text !== undefined && holdsTerm(text, needle, matchCase));
