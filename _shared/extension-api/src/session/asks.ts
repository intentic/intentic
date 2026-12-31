import type { HostQuery, ViewAskAction } from "../api.js";
import type { Disposable } from "../disposable.js";

/* ONE PLACE FOR WHAT WAITS ON A PERSON (2.82.0): the Attention lane of the Agents board. What an extension prepared and
   may not do unasked (a post, an action, a hook set) is a card there, beside the agents that stand still on somebody, and
   is answered there. Until 2026-12-31 the host drew a page of its own for them, Asks. An ask waits for a person's yes, a
   card each. A problem found in the work is a finding (inbox.ts): those waiting on a person share one card there. */

// What sort of decision an ask is, which the Asks page filtered by; the board draws every sort alike. `questions`: a turn parked in its chat (a plan, a question, a
// permission); `connections`: what an agent needs to reach something (a connection, a secret, a credential, a role);
// `actions`: something prepared to be done in the world (a post, an action, an automation's run); `queued`: a call the
// guardrails held; `people`: a person or another sandbox asking; `sandbox`: a change to the sandbox itself (a tool in
// its image, a rule, hooks, an extension).
export type AskFacet = "questions" | "connections" | "actions" | "queued" | "people" | "sandbox";

// One thing a person owes this extension a decision on, in the host's one ask grammar. Plain values but the presses.
export interface Ask {
    // Unique within its source, stable for as long as the ask stands: a card stays open, and its press held, by it.
    readonly id: string;
    readonly facet: AskFacet;
    // What kind of thing it is, in a word or two ("Post", "Hooks"): said before its title.
    readonly kind: string;
    // What is asked, in one line ("Post to #general", "Let 3 hooks run"). Drawn as text, never markup.
    readonly title: string;
    // Where it comes from or goes, said after the title ("Discord · as acme").
    readonly context?: string | undefined;
    // What to read before deciding (a post's words, an action's plan); the host clamps it.
    readonly body?: string | undefined;
    // How `body` is written: `markdown` is drawn as a document, anything else as the plain text it is. Absent is text.
    readonly bodyFormat?: "text" | "markdown" | undefined;
    // One line beside the presses saying what they do ("Goes ahead after a 10-second hold you can call back").
    readonly note?: string | undefined;
    // An icon name from the host's icon set, or a brand slug the host draws as that platform's mark (`logo` wins).
    readonly icon?: string | undefined;
    readonly logo?: string | undefined;
    // When it was asked, epoch ms: the oldest is listed first.
    readonly since?: number | undefined;
    // It already tried and broke (a failed post, a record that could not be read), and waits on a person to retry or drop it.
    readonly broken?: boolean | undefined;
    // Up to three presses the host offers in place, the yes first; none leaves the answer to `open`.
    readonly actions?: readonly ViewAskAction[] | undefined;
}

// A source of asks: one extension's decisions, and its own view as where they are handled in depth (edited, scheduled,
// looked back on).
export interface AskSource {
    // The id of one of this extension's own `contributes.views`: the view `open` shows.
    readonly view: string;
    // Read inside the host's computed, as a view's badge is: cheap, pure, reading module state a poll keeps. Every ask
    // here is counted on the Agents tile, so a badge of the view's own would count it twice.
    readonly asks: () => readonly Ask[];
    // Opens one ask where it is handled in depth: its own view on it.
    readonly open: (id: string) => void;
    // The reads the Asks page wanted warm. The board draws an ask from what `asks` answers, so nothing reads this since
    // 2026-12-31: give the view its own `warm`.
    readonly warm?: (() => readonly HostQuery[]) | undefined;
}

export interface AsksApi {
    // `view` must be one of this extension's declared views, or the registration throws.
    register(source: AskSource): Disposable;
}
