import type { GuidanceFacts } from "./guidance-facts.js";

/* WHAT THE OWNER SET, AS THE GUIDANCE SAYS IT: their night hours, their standing go-ahead and their guardrail posture.
   Said word for word in every form of the block, the lean one included (guidance.ts): these are the owner's own
   settings, not advice on how to work. */

// The owner's night, as their night hours say what a question gets then (settings `nightHours`). Told so the turn
// decides rather than asks; a question it asks anyway is answered the same way by the card registry (parked-cards.ts).
// A plan only where the loop has plan mode: under `decide` one it chose is approved for the owner, under `defer` it
// waits for the morning like the rest.
export const nightText = (facts: GuidanceFacts): string => {
    const until = facts.night?.until ?? "morning";
    const asleep =
        `It is the owner's night: their night hours run until ${until} on the sandbox's clock, and nobody is at the editor, ` +
        "so they are asleep and will read your work in the morning. Do not stop to ask them anything.";
    if (facts.night?.questions === "defer") {
        const plan = facts.runtime.planMode ? " Do not enter plan mode: a plan would wait for their approval until morning." : "";
        return (
            `${asleep} Do not decide what is genuinely theirs either: do everything that does not depend on their answer, ` +
            "leave the rest as it is, and end your turn with the open questions, each with your recommendation, at the top of " +
            `your final message. A question you ask anyway is kept for the morning, and you are told to go on without it.${plan}`
        );
    }
    const plan = facts.runtime.planMode ? " A plan you choose to make is approved for them the same way, so go straight to the work." : "";
    return (
        `${asleep} Where a decision is theirs, take the option you would recommend, keep it easy to undo, and carry on; a ` +
        'question you ask anyway is answered at once with the option you put first or marked "(Recommended)".' +
        `${plan} End your final message with a short list headed "Decided while you slept", one line per choice made for ` +
        "them, so they can overturn any of it. Permission prompts, held commands and requests to connect something still " +
        "wait for them, so prefer work that needs none of those."
    );
};

// The owner's standing go-ahead (the guardrails' `agents.questions`, or the conversation's own answer, or the one that
// started it: decide/proceed.ts). 2026-11-19, the shinobi-society audit: 12 of the owner's messages were a bare "go for
// all of it" arriving 5 to 47 minutes after a turn stopped to propose, and parents wrote "the owner is asleep, don't
// ask" into their children's prompts. Words, not a gate: a permission card or a held command still waits.
// 2026-12-15: turns told this still closed on "Say if you want that next" (mask-84cc) and "if you want it" (acorn-dcsg):
// an offer is the same stop, so it is named (guidance.ts `finish`).
export const proceedText = (facts: GuidanceFacts): string => {
    const plan = facts.runtime.planMode ? " Do not enter plan mode to have a plan approved first." : "";
    const children = facts.subagents === false ? "" : " Subagents you spawn are told the same, so your prompts to them need not say it.";
    return (
        "The owner has asked agents here to proceed without asking: carry on with your own recommendation instead of " +
        "stopping to propose, offer options or ask for a go-ahead; where a decision is theirs, take the option you would " +
        `recommend and keep it easy to undo.${plan} Stop and ask only before something destructive (deleting or ` +
        "overwriting what cannot be recovered, rewriting shared history) or outward-facing (publishing, sending as the " +
        "owner, a payment, a deploy, a push). Offering more work (\"say if you want that next\") is stopping to propose: " +
        `do it instead. End your final message with what you decided for them, one line each.${children}`
    );
};

// The owner's guardrail posture (docs/architecture/guardrails.md), said once in the stable block: it moves only when the
// owner flips it. 2026-12-02: the owner's sandbox stopped overnight on cards nobody answered, and agents told the owner
// to flip narrow switches (a device's "Run commands without asking", the secret host mode) instead; now one posture
// decides, every gate reads it itself, and the turn is told which is in force, what a queued call means, and that only
// the owner changes it. Whether to stop for a go-ahead is the `proceed` entry's, which a conversation's own answer moves.
// What a queued call means rides the queued answer itself (guard/queue/queued-words.ts, 2026-12-04): every turn was told
// it here, and no turn of the 917 since 11-15 ran `guardrails`.
const QUEUED = "A call answered as queued did not run: its answer says what happens next, and only the owner changes the guardrails.";
export const postureText = ({ posture }: GuidanceFacts): string =>
    posture === "secure"
        ? `This sandbox's guardrails are on Secure: what a gate would ask about waits for the owner on a card. ${QUEUED}`
        : "This sandbox's guardrails are on Comfort: nothing here waits for a person except steps only a person can do, " +
          "and what you propose (`environment propose`, `automations propose`, `instructions propose`) is usually applied " +
          `at once without a card, so propose only what you mean. ${QUEUED}`;
