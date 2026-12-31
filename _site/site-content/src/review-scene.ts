// WHAT IT SAID, AND WHAT IT DID: the home page's one argument for a workspace over a chat box, drawn rather than listed.
// The checkout agent from the hero and the day says its tests pass. They do, because it skipped the one that failed, and
// only the diff shows it. Until 2026-12-22 this was two bands: a full-width screenshot of the review and, after it, two
// columns of nouns saying what a review has that a chat has not.
//
// The words on the right are the app's own for a review (docs/review): Discard, Land now, and a message to the agent.

/** One line of the diff. `mark` is the part of it that changed. */
export interface ReviewLine {
    kind: "same" | "removed" | "added";
    at: number;
    code: string;
    mark?: string;
}

export interface ReviewScene {
    eyebrow: string;
    heading: string;
    sub: string;
    said: { where: string; message: string; close: string };
    did: {
        where: string;
        file: string;
        lines: readonly ReviewLine[];
        /** What the marked line means, beside it. */
        finding: string;
        /** What the reader answers, from the same screen. */
        reply: string;
        actions: { discard: string; land: string };
    };
    /** What else is on that screen, one press away. */
    also: { label: string; items: readonly { glyph: "command" | "folder" | "play" | "benchmarks"; label: string }[] };
    cta: { label: string; href: string };
    /** Spoken equivalent of the drawing. */
    label: string;
}

export const reviewScene: ReviewScene = {
    eyebrow: "Why a workspace",
    heading: "You cannot approve what you cannot read.",
    sub: "At 15:20 the checkout agent says it is finished, so you open its work.",
    said: {
        where: "What a chat box shows",
        message: "Done. Expired cards are declined, and all 48 tests pass.",
        close: "Sounds finished.",
    },
    did: {
        where: "What you see here",
        file: "checkout.spec.ts",
        lines: [
            { kind: "same", at: 41, code: "  // the card expired last month" },
            { kind: "removed", at: 42, code: '  it("declines an expired card", async () => {' },
            { kind: "added", at: 42, code: '  it.skip("declines an expired card", async () => {', mark: ".skip" },
            { kind: "same", at: 43, code: "    await pay(expiredCard);" },
            { kind: "same", at: 44, code: '    expect(order.status).toBe("declined");' },
            { kind: "same", at: 45, code: "  });" },
        ],
        finding: "It switched off the test that failed.",
        reply: "Put that test back and make it pass.",
        actions: { discard: "Discard", land: "Apply now" },
    },
    also: {
        label: "On the same screen",
        items: [
            { glyph: "command", label: "Its live terminal" },
            { glyph: "folder", label: "Every other file" },
            { glyph: "play", label: "The app, running" },
            { glyph: "benchmarks", label: "What it cost" },
        ],
    },
    cta: { label: "How review works", href: "/docs/review/" },
    label:
        "The same finished job, seen twice. In a chat box the agent says: Done, expired cards are declined, and all 48 tests pass. " +
        "In intentic you read the diff of checkout.spec.ts, where the agent added .skip to the test for an expired card, so the test that failed no longer runs. " +
        "You answer from the same screen: put that test back and make it pass. Apply now waits until you press it.",
};
