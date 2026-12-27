import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import type { Directive } from "vue";
import type { FamilyChip } from "../../agent-status/agentStatus-chips";
import type { FleetAgent } from "../useAgents-fleet";
import { inProcess, type TrayChild } from "./childFold";

// ONE PEEK FOR THE WHOLE BOARD. A card used to hold some twenty small hovers, one per glyph and word, so a pointer crossing
// it raised and dropped a box at every step. Now each card and each row of its tray only says what it is about (`v-peek`),
// and the board raises one panel for it (BoardPeek.vue) from ONE SMALL SPOT ON IT, marked `data-peek-at`: the mark a card
// starts with (CardLead), the standing at the end of a tray's row. Raised from anywhere on the card, it was up on every pass of the
// pointer (2026-12-26, the owner). The other spot is a permission's line, which shows the `command` it asks about.

export type PeekSubject =
    // A card, or a conversation it started riding in its tray, which is an agent like any other.
    | { readonly kind: `card`; readonly agent: FleetAgent; readonly call?: FamilyChip | undefined; readonly riding?: true }
    // A subagent the card's runtime ran in-process, or a start still waiting: no conversation, so a few facts and no more.
    | { readonly kind: `subagent`; readonly session: SubagentSession; readonly provider: AgentProvider };

/** What a row of a tray is about. */
export const childSubject = (child: TrayChild, provider: AgentProvider): PeekSubject =>
    inProcess(child) ? { kind: `subagent`, session: child, provider } : { kind: `card`, agent: child, riding: true };

const subjects = new WeakMap<Element, () => PeekSubject>();

const hold = (el: HTMLElement, read: (() => PeekSubject) | undefined): void => {
    if (read === undefined) {
        subjects.delete(el);
        delete el.dataset[`peek`];
        delete el.dataset[`tips`];
        return;
    }
    subjects.set(el, read);
    el.dataset[`peek`] = ``;
    // The panel says what its marks mean, so they raise no hint of their own (@intentic/ui tooltip.ts, `spokenFor`).
    el.dataset[`tips`] = `presses`;
};

/** Says what the board's peek is about when a spot on this element raises it; `undefined` where no board raises one. */
export const vPeek: Directive<HTMLElement, (() => PeekSubject) | undefined> = {
    mounted: (el, { value }) => hold(el, value),
    updated: (el, { value, oldValue }) => {
        if (value !== oldValue) {
            hold(el, value);
        }
    },
    beforeUnmount: (el) => {
        subjects.delete(el);
    },
};

/** The spot a pointer is on that raises the peek: only on a card or a row that says what it is about. */
export const peekSpotAt = (target: EventTarget | null): HTMLElement | undefined => {
    const spot = target instanceof Element ? target.closest<HTMLElement>(`[data-peek-at]`) : null;
    return spot === null || spot.closest(`[data-peek]`) === null ? undefined : spot;
};

/** What a card or row says of itself now; read inside a render, so the panel follows it. */
export const peekSubjectAt = (card: Element): PeekSubject | undefined => subjects.get(card)?.();
