import type { TurnEnding } from "@intentic/sandbox-contract/events/transcript";
import type { AgentPress } from "@intentic/sandbox-contract/schemas/agent-press";
import { RETRY_LADDER_TRIES } from "@intentic/sandbox-contract/schemas/turn-break";
import type { HeldReason } from "../../../agent/run/turn/holds/held-turn.js";
import { beginTurn } from "../../actor/conversation-actors.testing.js";
import type { HeldRecord } from "../../actor/conversation-state.js";
import { type HeldReading, sendableAt } from "../../actor/limit-booking.js";
import type { Fleet } from "../agents-registry.js";
import { memoryFleet } from "../agents-registry.testing.js";
import { endingOf, type EndingFacts, pressOf, turnEndingOf } from "./turn-ending.js";

/* WHAT A PERSON'S CONTINUE DOES, AS THE CARD SAYS IT (AgentSummary.press) AND AS THE RECORD SAYS IT (the transcript's
   `ending`): one reading of the status, stored ending, held turn and booking. The chat's strip follows
   the card; when the two said different things, a card in Finished stood beside a composer offering a limit's Continue
   (2026-11-01, true-pine-bgzz), and a reloaded window lost its strip or kept one nothing would act on. */

const NOW = 1_800_000_000_000;
const RESET = NOW / 1000 + 3_600;

const INPUT = { conversationId: "c1", prompt: "Fix the parser" };
// SAFETY: `over` names only the keys its own wall's hold carries, which each fixture below does by hand: a limit's reopen
// and move, a stop's press-only mark, a flagged turn's fork point.
const record = (reason: HeldReason, over: Partial<HeldRecord> = {}): HeldRecord =>
    ({ input: INPUT, reason, ran: true, recordedAt: NOW - 60_000, fired: false, tries: 0, ...over }) as HeldRecord;

// Every way a conversation's actor can hold its last turn: none, each wall's, a stop held for a press alone, a stop whose
// ladder climbed, one the pass already fired, and what each way on costs.
const HOLDS: ReadonlyMap<string, HeldRecord | undefined> = new Map([
    ["none", undefined],
    ["limit", record("limit", { reopensAt: RESET, contextTokens: 40_000, handoffTokens: 2_000 })],
    ["limit, no reset", record("limit", { ran: false })],
    ["limit, moving", record("limit", { reopensAt: RESET, move: { account: "acct-2", carry: true } })],
    ["limit, fired", record("limit", { reopensAt: RESET, fired: true })],
    ["stopped", record("stopped", { contextTokens: 9_000 })],
    ["stopped, climbed", record("stopped", { tries: 2 })],
    ["stopped, press only", record("stopped", { pressOnly: true, tries: 2 })],
    ["stopped, fired", record("stopped", { fired: true, tries: 1 })],
    ["flagged", record("flagged", { resumeAt: "entry-before-stop" })],
    ["door", record("door", { ran: false })],
    ["outage", record("outage")],
    ["auth", record("auth")],
    ["overflow", record("overflow")],
]);

// The named cases the spec is about, spelled out: [what, the card, the hold beside it, the ending a press carries on].
const NAMED: readonly (readonly [string, EndingFacts, string, TurnEnding])[] = [
    ["a person's Stop", { status: "stopped" }, "stopped", { reason: "stopped" }],
    ["a daemon killed under the turn", { status: "interrupted" }, "stopped", { reason: "stopped" }],
    ["a death nothing coded", { status: "error" }, "stopped", { reason: "stopped", held: { ran: true, contextTokens: 9_000 } }],
    ["a ladder that climbed", { status: "error" }, "stopped, climbed", { reason: "stopped", held: { ran: true }, retries: { made: 2, max: RETRY_LADDER_TRIES } }],
    ["a turn at its own ceiling", { status: "error", failureCode: "turn-cap" }, "stopped, press only", { reason: "stopped", held: { ran: true, pressOnly: true } }],
    ["an outage", { status: "error", failureCode: "provider-outage" }, "outage", { reason: "outage" }],
    ["a flagged turn", { status: "error", failureCode: "safeguard-flagged" }, "flagged", { reason: "flagged", held: { ran: true } }],
    [
        "a spent allowance booked to go again",
        { status: "error", failureCode: "rate_limit", limitResetsAt: RESET, next: { kind: "rerun", at: NOW + 90_000 } },
        "limit",
        { reason: "limit", resetsAt: RESET, held: { ran: true, contextTokens: 40_000, handoffTokens: 2_000 }, scheduled: true, nextAt: NOW / 1000 + 90 },
    ],
    ["a spent allowance with no reset, held", { status: "error", failureCode: "rate_limit" }, "limit, no reset", { reason: "limit", held: { ran: false } }],
    ["a spent allowance nothing holds", { status: "error", failureCode: "rate_limit", limitResetsAt: RESET }, "none", { reason: "limit", resetsAt: RESET }],
    [
        "a spent allowance moving",
        { status: "error", failureCode: "rate_limit", next: { kind: "rerun", at: NOW, onto: "acct-2" } },
        "limit, moving",
        { reason: "limit", held: { ran: true, moving: "acct-2" }, scheduled: true },
    ],
];

describe("the press, read off the card and the turn the actor holds", () => {
    test.each(NAMED)("continues %s", (_name, card, hold, ending) => {
        expect(pressOf(card, HOLDS.get(hold), NOW)).toEqual({ kind: "continue", ending });
    });

    // 2026-11-01, true-pine-bgzz: the card in Finished, the composer still saying "Limit reached, work kept". A card whose
    // turn finished has nothing to press, whatever an earlier refusal left on the actor.
    test("offers nothing on a card whose last turn finished, whatever an earlier refusal left held", () => {
        for (const status of ["idle", "ready", "landed"] as const) {
            expect(pressOf({ status, failureCode: "rate_limit" }, HOLDS.get("limit"), NOW)).toEqual({ kind: "none" });
        }
    });
});

// 2026-11-05: a failure nothing coded, back the same with nothing run, was carried on by every press of Continue. From
// the second time the card offers no press: the chat offers the ways out instead.
test("a failure that came back the same with nothing run offers no press", () => {
    const card: EndingFacts = { status: "error", failureRepeats: 2 };
    expect(turnEndingOf(card, undefined, NOW)).toBeUndefined();
    expect(pressOf(card, undefined, NOW).kind).not.toBe("continue");
    // Once, it is still a turn that stopped short, carried on by a press.
    expect(turnEndingOf({ status: "error" }, undefined, NOW)).toEqual({ reason: "stopped" });
});

/* EVERY CHANGE TO THE HELD TURN REACHES EVERY WINDOW. The card's `press`, like its `next`, is derived from the hold each
   time the card is projected, so what carries it out is a broadcast after each change: one the change makes itself (a
   hold the pass read again, a hand-off pick, a fire, a drop, a hold restored) or the settle or begin it rides with (a
   refusal held, a turn superseding the hold). A change no send followed would leave every window's strip on the old
   press until something unrelated moved the card. */

describe("a held turn's every change", () => {
    const PROFILE = { agent: "claude", harness: "native" } as const;
    const input = { conversationId: "c1", prompt: "Fix the parser" };

    // The roster as each send carried it: c1's press, in order.
    const watching = (fleet: Fleet) => {
        const sent: (AgentPress | undefined)[] = [];
        fleet.agents.subscribe((agents) => sent.push(agents.find((agent) => agent.id === "c1")?.press));
        return {
            // Something went out since the last look, and its last word is the card's press now.
            sentSince: (from: number) => ({ count: sent.length - from, last: sent.at(-1), now: fleet.agents.get("c1")?.press }),
            mark: () => sent.length,
        };
    };

    test("is published with the press it leaves", async () => {
        const fleet = memoryFleet();
        await fleet.agents.init();
        const roster = watching(fleet);
        // A change, and every effect it named run (a settle's broadcast follows its write).
        const published = async (change: () => Promise<void> | void): Promise<{ count: number; last: AgentPress | undefined; now: AgentPress | undefined }> => {
            const from = roster.mark();
            await change();
            return roster.sentSince(from);
        };
        const told = async (event: Parameters<typeof fleet.conversations.send>[1], now?: number): Promise<void> => {
            await fleet.conversations.send("c1", event, now).settled;
        };
        const agrees = (sent: { count: number; last: AgentPress | undefined; now: AgentPress | undefined }): void => {
            expect(sent.count).toBeGreaterThan(0);
            expect(sent.last).toEqual(sent.now);
            expect(endingOf(fleet, "c1")).toEqual(sent.now?.kind === "continue" ? sent.now.ending : undefined);
        };

        // A spent allowance refused with no instant, held: the refusal's settle publishes it.
        await beginTurn(fleet.conversations, { conversationId: "c1", isolated: true, prompt: "Fix the parser", profile: PROFILE }, 1_000);
        fleet.conversations.send("c1", { kind: "frame", frame: { kind: "error", code: "rate_limit", message: "spent", autoResume: "available", held: { ran: true } } });
        fleet.conversations.send("c1", { kind: "turn-held", held: { input, reason: "limit", ran: true } }, 1_500);
        let sent = await published(() => told({ kind: "settle" }, 2_000));
        agrees(sent);
        expect(sent.now).toEqual({ kind: "continue", ending: { reason: "limit", held: { ran: true } } });

        // The pass reads its pool's reopen off the records (held-verdict.ts).
        const reopensAt = Math.ceil(Date.now() / 1000) + 3_600;
        const read = (reading: HeldReading) => async (): Promise<void> => {
            const judged = fleet.conversations.state("c1")?.resume.held;
            if (judged === undefined) {
                throw new Error("expected a hold");
            }
            await told({ kind: "held-read", judged, reading });
        };
        sent = await published(read({ at: sendableAt(reopensAt), reopensAt }));
        agrees(sent);
        expect(sent.now).toMatchObject({ ending: { resetsAt: reopensAt } });

        // The conversation's answer books it: the policy write publishes the booking.
        sent = await published(async () => {
            await fleet.agents.setBreakPolicy("c1", "limit", "resend");
        });
        agrees(sent);
        expect(sent.now).toMatchObject({ ending: { scheduled: true, nextAt: Math.ceil(sendableAt(reopensAt) / 1000) } });

        // The pass reads a wall in front of where it goes: the booking moves behind it.
        const wall = reopensAt + 3_600;
        sent = await published(read({ at: sendableAt(wall), reopensAt: wall }));
        agrees(sent);
        expect(sent.now).toMatchObject({ ending: { resetsAt: wall, nextAt: Math.ceil(sendableAt(wall) / 1000) } });

        // Its one dispatch: nothing is booked any more, and every window hears so before the re-run begins, if it ever does.
        const judged = fleet.conversations.state("c1")?.resume.held;
        if (judged === undefined) {
            throw new Error("expected a hold");
        }
        sent = await published(() => told({ kind: "held-fired", ladder: false, judged }));
        agrees(sent);
        expect(sent.now).toEqual({ kind: "continue", ending: { reason: "limit", resetsAt: wall, held: { ran: true } } });

        // A cancel drops it: nothing held, and the reopen the pass found went with the hold (the refusal named none).
        sent = await published(() => told({ kind: "resume-dropped" }));
        agrees(sent);
        expect(sent.now).toEqual({ kind: "continue", ending: { reason: "limit" } });

        // A boot puts a hold back.
        sent = await published(() => told({ kind: "hold-restored", held: { input, reason: "limit", ran: false, recordedAt: Date.now(), fired: false, tries: 0 } }));
        agrees(sent);
        expect(sent.now).toMatchObject({ ending: { held: { ran: false } } });

        // A turn takes the hold's place: its begin publishes that nothing is left to press.
        sent = await published(async () => {
            await beginTurn(fleet.conversations, { conversationId: "c1", isolated: true, prompt: "go on", profile: PROFILE }, Date.now());
            await told({ kind: "resume-superseded" });
        });
        expect(sent.count).toBeGreaterThan(0);
        expect(fleet.agents.get("c1")?.press).toEqual({ kind: "none" });

        // It reaches its own ceiling: held for a press alone, which the settle publishes.
        fleet.conversations.send("c1", { kind: "frame", frame: { kind: "error", code: "turn-cap", message: "Reached the maximum number of turns.", autoResume: "available", held: { ran: true, pressOnly: true } } });
        fleet.conversations.send("c1", { kind: "turn-held", held: { input, reason: "stopped", ran: true, pressOnly: true } });
        sent = await published(() => told({ kind: "settle" }));
        agrees(sent);
        expect(sent.now).toEqual({ kind: "continue", ending: { reason: "stopped", held: { ran: true, pressOnly: true } } });
    });
});
