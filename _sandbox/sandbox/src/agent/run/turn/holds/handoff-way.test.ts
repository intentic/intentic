import type { HandoffMode, HandoffOffer } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../../composition.js";
import type { RoutedTurn } from "../../../../seams/turn-starter.js";
import { handoffOfferOf } from "../../../providers/limit-handoff.js";
import { handoffFor, handoffWayOf, keptHandoffOf, withoutSession, withUnsentWords } from "./handoff-way.js";
import type { HeldOf, HeldTurn } from "./held-turn.js";
import { RESUME_NOTES, withResumeNote } from "@intentic/sandbox-contract/events/resume";
import { ATTACHMENT_LIMIT } from "@intentic/sandbox-contract/schemas/agent";

/* proud-meadow-86lu, 2026-10-26: a Codex turn held for a spent allowance, its card reading Summary. A "Continue" booked
   for the reset took the held turn's place and went on the old session whole, and when that was refused at the reset
   the re-run opened fresh with the bare record: no summary was ever written. The words that take a held turn's place now
   go on the hold's pick, and a refusal that runs nothing keeps the summary they were going on by. */

const OFFER: HandoffOffer = {
    suggested: "trim",
    basis: "size",
    carry: { tokens: 420_000 },
    trim: { tokens: 110_000, cleared: 180 },
    summary: { tokens: 40_000, reads: 300_000 },
};

const HELD_INPUT = { conversationId: "c1", prompt: "Port the EZD connector", agent: "codex", harness: "native", account: "acct-1" } as const;

const held = (over: Partial<Omit<HeldOf<"limit">, "reason" | "onto">> = {}): HeldOf<"limit"> => ({
    input: HELD_INPUT,
    reason: "limit",
    sessionId: "thr-1",
    ran: true,
    contextTokens: 420_000,
    handoff: OFFER,
    ...over,
});

// The turn as it reaches the runtime: routed, on the held turn's own runtime unless a case moves it.
const turn = (over: Partial<RoutedTurn> = {}): RoutedTurn => ({ conversationId: "c1", prompt: "Continue", agent: "codex", harness: "native", account: "acct-1", ...over });

const picked = (chosen: HandoffMode) => held({ handoff: { ...OFFER, chosen } });
const { trim: _trim, ...NO_TRIM } = OFFER;
const { summary: _summary, ...NO_SUMMARY } = OFFER;
// The press as the editor sends it: the runtime it runs on, and here the same one the turn held.
const HERE = { agent: "codex", harness: "native" } as const;

test.each<[string, HeldTurn, Parameters<typeof handoffFor>[1], HandoffMode | undefined]>([
    ["takes the suggestion when nobody picked", held(), undefined, "trim"],
    ["takes the person's pick over the suggestion", picked("carry"), undefined, "carry"],
    ["takes the press's word over both", picked("carry"), { ...HERE, handoff: "summary" }, "summary"],
    ["reads an older editor's carry as a pick to carry", held(), { ...HERE, carry: true }, "carry"],
    ["never carries onto a runtime holding no session", picked("carry"), { agent: "claude", harness: "native" }, "summary"],
    ["never carries a session the provider never answered in", held({ ran: false }), { ...HERE, handoff: "carry" }, "summary"],
    ["never trims a session another account refused", held({ carryRefused: true }), undefined, "summary"],
    ["skips a way the offer does not have", held({ handoff: NO_TRIM }), { ...HERE, handoff: "trim" }, "summary"],
    ["has no way where the hold made no offer", held({ handoff: undefined }), { ...HERE, handoff: "trim" }, undefined],
    ["has no way on another wall's hold", { input: HELD_INPUT, reason: "outage", sessionId: "thr-1", ran: true }, undefined, undefined],
])("a press on a spent allowance's hold %s", (_, hold, press, way) => {
    expect(handoffFor(hold, press)).toBe(way);
});

test.each<[string, Partial<RoutedTurn>, HeldTurn | undefined, HandoffMode | undefined]>([
    ["new words go on the person's pick on the card", {}, picked("summary"), "summary"],
    ["new words nobody picked a way for go on the card's suggestion", {}, held(), "trim"],
    ["new words onto another runtime never carry a session it cannot read", { agent: "claude", account: undefined }, picked("carry"), "summary"],
    ["new words on another wall's hold go on as they always did", {}, { input: HELD_INPUT, reason: "outage", sessionId: "thr-1", ran: true }, undefined],
    ["new words with nothing held go on as they always did", {}, undefined, undefined],
    // The composer's Start fresh is a pick too, and the later one.
    ["new words that ask for a fresh session go on no way of the card's", { startFresh: true }, picked("carry"), undefined],
    ["a re-run sent as a summary goes as one", { resume: "summarized" }, held(), "summary"],
    ["a re-run sent trimmed goes trimmed", { resume: "trimmed" }, held(), "trim"],
    ["a re-run sent on its own session carries it", { resume: "limit" }, held(), "carry"],
    ["a re-run sent on another account's carries it", { resume: "carried" }, held(), "carry"],
    // Carrying is only a way among others where the hold offered a choice.
    ["a re-run on its own session says nothing where no choice was offered", { resume: "limit" }, held({ handoff: undefined }), undefined],
    ["a door's re-run says nothing", { resume: "door" }, held(), undefined],
])("%s", (_, over, hold, way) => {
    expect(handoffWayOf(turn(over), hold)).toBe(way);
});

describe("the way a turn keeps for a refusal that runs nothing", () => {
    const SUMMARY_ONLY = { suggested: "summary", basis: "size", summary: OFFER.summary } as const;

    // Its session is gone either way (the re-run opens fresh): carrying or trimming one is no longer on offer.
    test("is only the summary it was going on by, with the pick where that chose it", async () => {
        const kept = keptHandoffOf({ held: picked("summary"), way: "summary" });
        expect(kept).toStrictEqual({ ...SUMMARY_ONLY, chosen: "summary" });
        expect(keptHandoffOf({ held: picked("carry"), way: "summary" })).toStrictEqual(SUMMARY_ONLY);
        // A turn that never ran offers nothing of its own session; what it kept is the one way on its hold still has.
        const params = { turn: { ...turn(), conversationId: "c1" }, sessionId: undefined, contextTokens: undefined, handoffTokens: 1_200, rows: [] };
        const services = unstubbed<Services>("services", {});
        expect(await handoffOfferOf(services, { ...params, ran: false, kept })).toBe(kept);
        expect(await handoffOfferOf(services, { ...params, ran: false })).toBeUndefined();
    });

    test("is nothing for a turn going on any other way, or from a hold with no summary to keep", () => {
        expect(keptHandoffOf({ held: held(), way: "trim" })).toBeUndefined();
        expect(keptHandoffOf({ held: held({ handoff: NO_SUMMARY }), way: "summary" })).toBeUndefined();
        expect(keptHandoffOf({ held: undefined, way: "summary" })).toBeUndefined();
    });
});

test("a turn going on by a summary drops its session and the cut it would resume at, and nothing else", () => {
    const resuming = turn({ sessionId: "thr-1", resumeAt: "msg-9", model: "gpt-6.1-sol" });
    expect(withoutSession(resuming)).toStrictEqual(turn({ model: "gpt-6.1-sol" }));
});

/* Gap 6, 2026-11-03: a person's turn a spent allowance refused before the model answered stays drawn in the chat under
   its "Limit reached", held for Continue. The person typed something new instead, and the new turn superseded the hold:
   the session it resumed never read the refused words, so the model answered only the new ones while the chat showed
   both sent. The new words now go out behind the ones nothing ever read. */
describe("a person's new words over a held turn no model read", () => {
    const ADA = { actor: "ada@example.com", speaker: { kind: "person", email: "ada@example.com" } } as const;
    const refused = (over: Partial<HeldTurn["input"]> = {}, hold: Partial<HeldOf<"limit">> = {}): HeldTurn =>
        held({ input: { ...HELD_INPUT, ...ADA, ...over }, ran: false, handoff: undefined, ...hold });
    const said = (over: Partial<RoutedTurn> = {}): RoutedTurn => turn({ prompt: "and add a test for it", ...ADA, ...over });

    test("go out behind the held words, with the held turn's files and mentions, each once", () => {
        const joined = withUnsentWords(said({ attachments: ["b.png"], mentions: ["src/a.ts", "a.png"] }), refused({ attachments: ["a.png"], mentions: ["src/a.ts"] }));
        expect(joined.prompt).toBe("Port the EZD connector\n\nand add a test for it");
        expect(joined.attachments).toStrictEqual(["a.png", "b.png"]);
        expect(joined.mentions).toStrictEqual(["src/a.ts"]);
    });

    // A re-run whose own note says nothing was read (the press's `refused`, a door's): the words without the note.
    test("carry a re-run's words without the note it was sent with, where that note says nothing was read", () => {
        for (const resume of ["refused", "door"] as const) {
            const rerun = refused({ prompt: withResumeNote(HELD_INPUT.prompt, RESUME_NOTES[resume]), resume });
            expect(withUnsentWords(said(), rerun).prompt).toBe("Port the EZD connector\n\nand add a test for it");
        }
    });

    // The door's run is recorded but never seen: a fresh session seeded from the record must not read the words twice.
    test("count a door's run among the runs the model never saw", () => {
        const door: HeldTurn = { input: { ...HELD_INPUT, ...ADA }, reason: "door", ran: false, run: "run-door" };
        expect(withUnsentWords(said({ unseenRuns: ["run-0"] }), door)).toMatchObject({ prompt: "Port the EZD connector\n\nand add a test for it", unseenRuns: ["run-0", "run-door"] });
    });

    const UNCHANGED: readonly [string, RoutedTurn, HeldTurn | undefined][] = [
        ["nothing is held", said(), undefined],
        ["the held turn answered, so its session has its words", said(), refused({}, { ran: true })],
        ["a press re-runs the held turn itself", said({ resume: "refused" }), refused()],
        ["a flagged turn's words would only meet the same classifier", said(), { input: { ...HELD_INPUT, ...ADA }, reason: "flagged", ran: false }],
        ["another person's words: a turn has one owner", said({ actor: "bo@example.com", speaker: { kind: "person", email: "bo@example.com" } }), refused()],
        ["the held words were the sandbox's", said(), refused({ speaker: { kind: "sandbox", source: "watch" } })],
        ["the new words are a child's report", said({ speaker: { kind: "agent", conversationId: "child" } }), refused()],
        ["the held turn re-ran words a model already read", said(), refused({ prompt: withResumeNote(HELD_INPUT.prompt, RESUME_NOTES.stopped), resume: "stopped" })],
        ["the new words are a command the harness reads only at the start", said({ prompt: "/compact" }), refused()],
        ["the held words were a command", said(), refused({ prompt: "/review" })],
        ["together they carry more files than one turn may", said({ attachments: Array.from({ length: ATTACHMENT_LIMIT }, (_, i) => `n${i}.png`) }), refused({ attachments: ["a.png"] })],
    ];
    test.each(UNCHANGED)("go as they were sent where %s", (_, input, hold) => {
        expect(withUnsentWords(input, hold)).toBe(input);
    });
});
