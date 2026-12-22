import type { TurnFact } from "@intentic/sandbox-contract/events/agent-events";
import type { AttachEntry } from "../../../../conversations/actor/conversation-holdings.js";

/* WHAT A RUN'S FACTS COME TO, for a window that joins it late. A fact states how something stands, so a newer one of the
   same subject makes the older one history: a context reading after every model step, a file or a page streamed in
   stretches, a status line redrawn. Every one of them used to be held for the run's life and replayed to every attach,
   the whole text of every file the turn had written among them.

   Only the subjects below are let go of, each because nothing a reader does with its older facts outlives the newer one.
   The rest (a session minted, a terminal taken, a failure) are kept each, since what one means can hang on the ones
   around it: a new session clears the terminal the one before it drove. */

type FactEntry = Extract<AttachEntry, { kind: "fact" }>;
type Draft = Extract<TurnFact, { kind: "page_draft" | "file_draft" }>;

// What a fact is the latest word on; undefined for one that is never superseded.
const subjectOf = (fact: TurnFact): string | undefined => {
    switch (fact.kind) {
        case "context_usage":
        case "commands":
        case "provider_retry":
            return fact.kind;
        case "agent_status":
            return `${fact.kind} ${fact.key}`;
        case "page_draft":
        case "file_draft":
            return `${fact.kind} ${fact.callId}`;
        case "allowance_usage":
        case "account_usage":
            return `${fact.kind} ${fact.account ?? ""}`;
        case "rate_limit_info":
            return `${fact.kind} ${fact.account ?? ""} ${fact.rateLimitType ?? ""}`;
        default:
            return undefined;
    }
};

const isDraft = (fact: TurnFact): fact is Draft => fact.kind === "page_draft" || fact.kind === "file_draft";

// A draft's stretches so far as the one stretch they make up, under the rule a window folds them by (turnLiveState.ts): one
// starting where the text ends extends it, one starting earlier rewrites from there, one past the end is not drawn. What
// an earlier stretch said once (the title, the text an edit replaces) stands. A draft that is over is only that.
const drawnOut = <D extends Draft>(held: D, next: D): D =>
    next.done === true
        ? next
        : { ...held, ...next, at: held.at, text: next.at >= held.at && next.at <= held.at + held.text.length ? held.text.slice(0, next.at - held.at) + next.text : held.text };

export class StandingFacts {
    // By subject, a fact with none under its own number; each key set again as it moves, so the order is the run's.
    private readonly entries = new Map<string | number, FactEntry>();

    add(entry: FactEntry): void {
        const subject = subjectOf(entry.fact);
        if (subject === undefined) {
            this.entries.set(entry.seq, entry);
            return;
        }
        const held = this.entries.get(subject)?.fact;
        this.entries.delete(subject);
        const { fact } = entry;
        this.entries.set(subject, held !== undefined && isDraft(held) && isDraft(fact) ? { ...entry, fact: drawnOut(held, fact) } : entry);
    }

    /** The facts as they stand, in the order they were last said. */
    replay(): readonly AttachEntry[] {
        return [...this.entries.values()];
    }
}
