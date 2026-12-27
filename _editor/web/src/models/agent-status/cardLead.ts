import type { IconName } from "@intentic/ui";
import { awaitingUser, turnWorking } from "@intentic/sandbox-contract/models/agent-standing";
import { laneOf, type RimAgent, type TileRim, tileRim } from "./agentStatus-lanes";
import { agentStatusMeta } from "./agentStatus-meta";

// WHAT A SESSION'S LINE STARTS WITH: HOW IT STANDS, on the board's card and the chat list's row alike. Until 2026-12-27 it
// was a ring with a disc in it, which on half the cards said only which lane they were in, while the standing had a second
// mark at the line's far end. The owner chose one mark, at the start: what is in hand, what the card waits on, or how it
// ended. A kind is said elsewhere (how many agents it started, on the facts line), except a stack's: the runs of an
// automation or an extension end alike, so there the mark is what opens them.

export type CardLead =
    // A turn at work through a checklist, or a finished card whose list was left short: a tick per item.
    | { readonly kind: `steps`; readonly rim: TileRim }
    // A turn at work with no list to count.
    | { readonly kind: `live` }
    // `label` only where nothing else on the line says it: a wait's words stand beside its time.
    | { readonly kind: `mark`; readonly icon: IconName; readonly class: string; readonly spin?: boolean | undefined; readonly label?: string | undefined };

export interface LeadReading {
    readonly agent: RimAgent;
    /** Its standing's glyph in the ink its host draws one in (agentStandingMeta, cornerInk). */
    readonly standing: { readonly icon: IconName; readonly spin?: boolean | undefined; readonly label: string; readonly class: string };
    /** What moves it next without the reader (agentStatus-clock's waitGlyph). */
    readonly waits?: IconName | undefined;
    /** What opened it, for a card whose runs all end alike. */
    readonly opener?: IconName | undefined;
    /** A receipt: a finished card that asks nothing, drawn without colour. */
    readonly quiet: boolean;
}

// One item is the work itself, which `live` already says.
const counted = (agent: RimAgent): boolean => (agent.checklist?.total ?? 0) > 1;
const leftShort = ({ checklist }: RimAgent): boolean => checklist !== undefined && checklist.done < checklist.total;

export const cardLead = ({ agent, standing, waits, opener, quiet }: LeadReading): CardLead => {
    const lane = laneOf(agent);
    const ended = agent.status === `idle` || agent.status === `landed`;
    // Before the turn it may still be in: one parked on the reader is not at work. A failure or a clash in the same lane
    // keeps its own glyph, which says more than that it asks.
    if (lane === `attention` && (awaitingUser(agent) || ended || agent.status === `ready`)) {
        const { icon, label, class: ink } = agentStatusMeta(`awaiting`);
        return { kind: `mark`, icon, label, class: ink };
    }
    if (turnWorking(agent)) {
        return counted(agent) ? { kind: `steps`, rim: tileRim(agent, { quiet }) } : { kind: `live` };
    }
    if (waits !== undefined && agent.status !== `conflict` && !agent.attention.conflict) {
        return { kind: `mark`, icon: waits, class: `text-muted` };
    }
    if (ended && counted(agent) && leftShort(agent)) {
        return { kind: `steps`, rim: tileRim(agent, { quiet }) };
    }
    if (ended && opener !== undefined) {
        return { kind: `mark`, icon: opener, label: standing.label, class: `text-muted` };
    }
    // A draft's words waiting to be sent have a mark that says so (UnsentMark).
    return { kind: `mark`, icon: standing.icon, spin: standing.spin, label: agent.status === `draft` ? undefined : standing.label, class: standing.class };
};
