// Shared source for the Automate card, home page and /features/automate/ hero: all three explain the same machine
// (what wakes a run, the optional check, and both outcomes). Renderers map the subject names to the editor's glyphs.

/** One thing that can wake a run: the event as a noun, and where it comes from. */
export interface AutomateTrigger {
    /** The event itself, capitalised as the chip prints it. */
    label: string;
    /** The provider or mechanism behind it — what makes the row checkable rather than a category. */
    source: string;
    /** Key into the shared site-to-editor glyph map. */
    icon: "push" | "alert" | "payment" | "email" | "message" | "schedule";
}

export interface AutomateMachine {
    events: { eyebrow: string; items: AutomateTrigger[] };
    // The check: a gate with two exits, `pass`/`skip`; exit 0 wakes the agent, anything else is skipped.
    check: {
        eyebrow: string;
        title: string;
        body: string;
        optional: string;
        /** What happens when the optional command is not configured. */
        direct: string;
        /** A concrete command, not a placeholder. */
        example: { caption: string; command: string };
        pass: { code: string; note: string };
        skip: { code: string; note: string };
    };
    /** What a run turns out to be; points are listed in the order they happen. */
    run: { eyebrow: string; title: string; points: string[] };
    /** The cheaper outcome stays visible beside a run: it is a recorded result, not a missing path. */
    skip: { title: string; body: string };
    /** Spoken equivalent of the diagram, for screen readers; must carry the full sequence. */
    label: string;
}

/** The first thing that can wake a run, and the one the compact flow below leads with. */
const push: AutomateTrigger = { label: "A push", source: "GitHub · GitLab", icon: "push" };

export const automateMachine: AutomateMachine = {
    events: {
        eyebrow: "Wakes on",
        // Each item names the concrete system it comes from, not a category.
        items: [
            push,
            { label: "An alert", source: "Sentry", icon: "alert" },
            { label: "A payment", source: "Stripe", icon: "payment" },
            { label: "An email", source: "any IMAP inbox", icon: "email" },
            { label: "A message", source: "Discord · Slack", icon: "message" },
            { label: "A schedule", source: "cron", icon: "schedule" },
        ],
    },
    check: {
        eyebrow: "Your check",
        title: "Your own command reads the event first",
        body: "One line, run in your workspace, that decides whether this particular event is worth waking an agent for.",
        optional: "optional",
        direct: "No check? The event starts a session directly.",
        // Keep short: this sets on one line in a narrow panel; a wrapped command stops reading as an example.
        example: { caption: "a nightly sweep", command: 'test -n "$(git diff)"' },
        pass: { code: "exit 0", note: "wake an agent" },
        skip: { code: "anything else", note: "skipped, nothing spent" },
    },
    run: {
        eyebrow: "Outcomes",
        title: "A fresh agent session",
        points: ["Opens on your board, with its own transcript", "Its own branch and checkout", "Nothing lands until you have read the diff"],
    },
    skip: { title: "Run skipped", body: "Recorded on the automation. No agent turn, nothing spent." },
    label:
        "How an automation runs: a push, an alert, a payment, an email, a message or a schedule wakes it. " +
        "An optional command of yours reads the event first: exit 0 and an agent wakes, anything else is recorded as skipped and costs nothing. " +
        "Without a check, the event starts a session directly. " +
        "A run is a fresh agent session on your board, with its own transcript, its own branch and checkout, and nothing landing until you have read the diff.",
};

/** The same machine at a glance, for a card too small for the stations: what wakes a run, the check, what it becomes.
 *  Every word is the machine's own, so the card and the figure cannot disagree. */
export const automateFlow = {
    caption: "An event wakes your check, and a pass starts a fresh agent session.",
    nodes: [
        { title: push.label, label: push.source },
        { title: automateMachine.check.eyebrow, label: automateMachine.check.pass.code },
        { title: automateMachine.run.title, label: "its own branch" },
    ],
};
