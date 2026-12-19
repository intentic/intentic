import type { HostQuery, ViewAskAction } from "../api.js";
import type { Disposable } from "../disposable.js";

/* ONE PLACE FOR WHAT WAITS ON A PERSON (2.82.0). Every pending ask in the sandbox, drawn by the host as one rail
   destination, Asks: what turns are parked on in their chats, what agents need to work (a connection, a secret, a tool),
   the calls the guardrails queued, people asking for access, and whatever an extension prepared and may not do unasked
   (a post, an action, a hook set). Each is answered where it is listed. An ask waits for a person's yes; a problem found
   in the work is a finding, and findings are the Inbox's (inbox.ts), never drawn here. */

// Which filter an ask is listed under on the Asks page. `questions`: a turn parked in its chat (a plan, a question, a
// permission); `connections`: what an agent needs to reach something (a connection, a secret, a credential, a role);
// `actions`: something prepared to be done in the world (a post, an action, an automation's run); `queued`: a call the
// guardrails held; `people`: a person or another sandbox asking; `sandbox`: a change to the sandbox itself (a tool in
// its image, a rule, hooks, an extension).
export type AskFacet = "questions" | "connections" | "actions" | "queued" | "people" | "sandbox";

// One thing a person owes this extension a decision on, in the host's one ask grammar. Plain values but the presses.
export interface Ask {
    // Unique within its source, stable for as long as the ask stands: the page keeps its selection by it.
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
    // The id of one of this extension's own `contributes.views`: the view `open` shows, which leaves the rail for the
    // Asks tile, and is still opened by its address.
    readonly view: string;
    // Read inside the host's computed, as a view's badge is: cheap, pure, reading module state a poll keeps. Every ask
    // here is counted on the Asks tile: nothing else counts it once its view leaves the rail.
    readonly asks: () => readonly Ask[];
    // Opens one ask where it is handled in depth: its own view on it.
    readonly open: (id: string) => void;
    // The reads the Asks page wants warm, as a view's `warm`.
    readonly warm?: (() => readonly HostQuery[]) | undefined;
}

export interface AsksApi {
    // `view` must be one of this extension's declared views, or the registration throws.
    register(source: AskSource): Disposable;
}
