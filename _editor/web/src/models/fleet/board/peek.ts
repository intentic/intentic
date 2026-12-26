import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import type { Directive } from "vue";
import type { FamilyChip } from "../../agent-status/agentStatus-chips";
import type { FleetAgent } from "../useAgents-fleet";
import { inProcess, type TrayChild } from "./childFold";

// ONE PEEK FOR THE WHOLE BOARD. A card used to hold some twenty small hovers, one per glyph and word, so a pointer crossing
// it raised and dropped a box at every step. Now each card and each row of its tray only says what it is about (`v-peek`),
// and the board raises one panel beside it that holds all of it (BoardPeek.vue). What the pointer rests on inside the card
// is named by its mark (`data-fact`) and lit in the panel, so a glyph is still answered by pointing at it.

export type PeekSubject =
    // A card, or a conversation it started riding in its tray, which is an agent like any other.
    | { readonly kind: `card`; readonly agent: FleetAgent; readonly call?: FamilyChip | undefined }
    // A subagent the card's runtime ran in-process, or a start still waiting: no conversation, so a few facts and no more.
    | { readonly kind: `subagent`; readonly session: SubagentSession; readonly provider: AgentProvider };

/** What a row of a tray is about. */
export const childSubject = (child: TrayChild, provider: AgentProvider): PeekSubject =>
    inProcess(child) ? { kind: `subagent`, session: child, provider } : { kind: `card`, agent: child };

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

/** Says what the board's peek is about while the pointer is on this element; `undefined` where no board raises one. */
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

/** The card or row a pointer or a focus landed in. */
export const peekedAt = (target: EventTarget | null): HTMLElement | undefined =>
    target instanceof Element ? (target.closest<HTMLElement>(`[data-peek]`) ?? undefined) : undefined;

/** Which of its facts that is, by the mark's own name for it. */
export const factAt = (target: EventTarget | null): string | undefined =>
    target instanceof Element ? target.closest<HTMLElement>(`[data-fact]`)?.dataset[`fact`] : undefined;

/** What a card or row says of itself now; read inside a render, so the panel follows it. */
export const subjectOf = (el: Element): PeekSubject | undefined => subjects.get(el)?.();
