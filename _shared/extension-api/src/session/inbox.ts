import type { HostQuery, PickedModel } from "../api.js";
import type { Disposable } from "../disposable.js";

/* ONE INBOX OF FINDINGS (2.81.0). Problems found in the work, from wherever they come from, drawn by the host as one rail
   destination: what the owner's users hit (the reporter SDK), the forges' open issues and pull requests, CI, what
   PostHog measures, and reports other sandboxes send. Every source's rows read the same way: whose move it is, how bad,
   the agent on it and the one press that puts an agent on it; a row opens the source's own view, which keeps its detail.
   A finding is a problem; a decision waiting for a person's yes is an ask, and asks are not drawn here. */

// The source a finding is filed under, the Inbox's facets. `users`: the owner's own users, through the reporter SDK;
// `forge`: an issue or pull request on GitHub or GitLab; `ci`: a pipeline; `posthog`: what PostHog measured; `sandboxes`:
// a report another sandbox of the account sent; `operations` (2.103.0): something that runs, as a check, a deploy or the
// service itself says it.
export type InboxFacet = "users" | "forge" | "ci" | "posthog" | "sandboxes" | "operations";

// Whose move it is: the reader's (also a row of what the board's Attention lane draws of them, since 2.109.0), an
// agent's (one is on it), or somebody else's (its author, other people, a check still running). A finding nobody needs to
// move on at all is not handed over.
export type InboxMove = "you" | "agent" | "others";

// How bad it is: danger for a breakage nobody is on, warning for trouble, info for routine. It is also whether the reader's
// move can wait: `info` is drawn apart as what can, folded on the board and never counted, so nobody's badge stands over a
// package bump. Say `warning` for what is worse tomorrow, or that another person waits on.
export type InboxSeverity = "danger" | "warning" | "info";

// The agent on a finding, as the contract's `fixStance` reads its latest attempt.
export interface InboxAgent {
    readonly conversationId: string;
    readonly stance: "working" | "needs-you" | "ready" | "landed" | "waiting" | "ended";
    // A few words of its state, the source's own ("Fixing", "Fix ready", "Gave it back").
    readonly label: string;
    // Hovering the chip: one more line, or nothing.
    readonly hint?: string | undefined;
}

// The press that puts an agent on a finding, drawn by the host as the app's run button over the source's model job.
export interface InboxFix {
    // The verb: "Fix with agent", "Review with agent", "Investigate", "Have agent do it".
    readonly label: string;
    // The model job the run is started under (a `contributes.modelRoles` id), which the button's caret re-points. Absent
    // for a source whose backend picks the model itself: the press is then a plain button, with no caret to promise a pick.
    readonly role?: string | undefined;
    // The attempt already made, so the picker ends in Continue or Start over.
    readonly attempt?: { readonly summary: string; readonly continuable: boolean } | undefined;
    // Trouble nobody is on, which may take the bright tier: the Inbox lights the topmost such press on its page and draws
    // every other press quiet, since presses repeat down the list.
    readonly loud?: boolean | undefined;
}

// (2.106.0) What the agent on a finding came to, for one that is still here after it ended: in its own words, as plain text.
export interface InboxOutcome {
    // What it left the reader to do, and where. The source's `fix` beside it is the press that has an agent do it.
    readonly step?: string | undefined;
    // Why the finding is still here.
    readonly why?: string | undefined;
}

// (2.116.0) A title as a list draws it, the way the app draws a session's: what it is about, strong, then what is wrong with it,
// quiet ("Nightly", "fails on main in web"). For a title the source makes itself or can take apart without rewording it;
// one a person wrote is looked for by their words, so it is left whole.
export interface InboxShort {
    readonly subject: string;
    readonly detail?: string | undefined;
}

// One problem, in the Inbox's one row grammar. Plain values only: the host draws every row the same way.
export interface InboxFinding {
    // Unique within its source; handed back to `open` and `fix`.
    readonly id: string;
    readonly facet: InboxFacet;
    // As its author wrote it: drawn as text, never markup.
    readonly title: string;
    // (2.116.0) Drawn in place of the title, which stays what a search, a hover and a screen reader are given. What it says
    // already (`where`, `ref`, `owes`) is not said again under it, so a source still sets those for an older host.
    readonly short?: InboxShort | undefined;
    // Where it is: a repository, a PostHog connection, a site, a sandbox.
    readonly where?: string | undefined;
    // Its own handle, when it has one ("#12", "!4", "main").
    readonly ref?: string | undefined;
    readonly move: InboxMove;
    // The reader's move, in a few words ("Review it", "Merge", "Close it: fixed by 1a2b3c"), for a finding whose move is
    // the reader's; for the others, what it waits on.
    readonly owes?: string | undefined;
    readonly severity: InboxSeverity;
    // When it last moved, or started where that is what matters (epoch ms): updated, last seen, first failed. Newest
    // first within a move and a severity; absent sorts last.
    readonly since?: number | undefined;
    readonly agent?: InboxAgent | undefined;
    // (2.109.0) The conversation an agent would run in, for one nobody is on: the id its problem has in the backend's `owed`
    // (`api.problems`). By this the host knows a finding that waits for the night's agents, which the board draws among what
    // is up next, and (2026-12-31) one whose agent has started since the source last read: it takes the finding off the
    // reader as the agent starts, in every window, where a source's own poll would leave it standing until its next read.
    readonly startsAs?: string | undefined;
    // (2.106.0) The step is drawn in place of `owes`, which still carries it for an older host; with none, the reason is. Until
    // 2.116.0 both were drawn whole under the row, a paragraph each. Now it is the one line they open with, and the rest of them
    // on a press: a step should open with what to do, and give how and where after that.
    readonly outcome?: InboxOutcome | undefined;
    // Present when a press would put an agent on it now.
    readonly fix?: InboxFix | undefined;
    // (2.105.0) A fix is in, or none is needed, and nothing is left but for the source to see it. The host files the finding apart from what
    // still needs somebody; `owes` then says what takes it away ("clears once the check passes") and `since` when the fix
    // landed. A source hands it back as the reader's move once it has been long enough and it is still there. An older
    // host files it by its `move`, which is never the reader's.
    readonly clearing?: true | undefined;
    // (2.105.0) The press that takes it away, for a finding that does not leave by itself once its fix is in ("Mark
    // fixed"). Needs the source's `done`; an older host draws no press, and the row's view has it.
    readonly done?: { readonly label: string } | undefined;
}

// What the run button's press carried: the caret's pick when the reader re-pointed it, the verb the picker ended with over
// an attempt already made, and the booking a spent allowance makes (the run held until it reopens).
export interface InboxFixPress {
    readonly pick?: PickedModel | undefined;
    readonly resume?: "continue" | "start-over" | undefined;
    readonly booking?: { readonly sendAt: number; readonly sendAtReopen: true } | undefined;
}

// A source of findings: one extension's rows, and its own view as their detail.
export interface InboxSource {
    // The id of one of this extension's own `contributes.views`: the view a row opens, which leaves the rail for the
    // Inbox's tile and is listed among the Inbox's places, and is still opened by its address. Drawn with <SplitView>, it
    // gets the Inbox's column where its own index would dock, so it narrows in its header (RepoPicker) instead.
    readonly view: string;
    // (2.103.0) The view keeps its own tile on the rail and is not one of the Inbox's places, for a view that is more than
    // the findings it hands over. An older host ignores this and moves the view.
    readonly ownTile?: boolean | undefined;
    // Read inside the host's computed, as a view's badge is: cheap, pure, reading module state a poll keeps.
    readonly findings: () => readonly InboxFinding[];
    // Opens one finding's detail: its own view on it, or a side view.
    readonly open: (id: string) => void;
    // Puts an agent on one finding. Settles once the agent is started or refused; the host draws its own wait meanwhile.
    readonly fix?: ((id: string, press: InboxFixPress) => Promise<void>) | undefined;
    // (2.105.0) Takes one finding away, on the press its `done` names. Settles once it is gone or refused.
    readonly done?: ((id: string) => Promise<void>) | undefined;
    // The reads the Inbox wants warm, as a view's `warm`.
    readonly warm?: (() => readonly HostQuery[]) | undefined;
}

export interface InboxApi {
    // `view` must be one of this extension's declared views, or the registration throws.
    register(source: InboxSource): Disposable;
}
