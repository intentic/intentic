import type { HandoffOffer } from "@intentic/sandbox-contract/schemas/providers/handoff";
import type { ResumeReason } from "@intentic/sandbox-contract/events/resume";
import { laneOf } from "@intentic/sandbox-contract/models/agent-lanes";
import type { AccountUsage, ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { unstubbed } from "@intentic/testing";
import { beginTurn } from "../../../conversations/actor/conversation-actors.testing.js";
import type { Services } from "../../../composition.js";
import type { TurnInput } from "../../../seams/turn-starter.js";
import { claudeLimitRefusal, claudeReading } from "../../providers/claude/claude-usage.testing.js";
import { ROSTER } from "../../../conversations/actor/subagent-roster.js";
import { opt } from "../../../opt.js";
import { CHILDREN, SEATS } from "../../subagents/child-records.js";
import { childRecordOf } from "../../subagents/child-spec.js";
import { noteSpawnedChild, openSpawnedChild } from "../../subagents/subagents.js";
import { ACCOUNTS_ALL } from "../../../secrets/credential-reach.js";
import { claimChildResume } from "../../subagents/fan-out-budget.js";
import { delegationLimits } from "../../subagents/starting/limits.js";
import { dropClaim, resetBudgetPlanner } from "../spend/budget-planner.js";
import { reopenedBy, sendableAt } from "../../../conversations/actor/limit-booking.js";
import { heldBehindLimit } from "../../../conversations/actor/queue-waits.js";
import { nextBookedSendAt } from "./booked-release.js";
import type { HeldOf, HeldTurn } from "./holds/held-turn.js";
import { heldFleet, PROMPT } from "./holds/held-fleet.testing.js";

const CLAUDE = { agent: "claude", harness: "native" } as const;
const NOW = 1_800_000_000_000;

// The resume pass reads every hold once, then walks them, awaiting each re-run's start before the next. A hold that
// changes meanwhile (a new refusal replaces it, a pick re-points it) is judged again on the next pass: the copy the pass
// read is never what fires, and the hold as it now stands keeps its own booking.
describe("the resume pass fires only the hold it judged", () => {
    const limitHold = (conversationId: string, prompt: string, account?: string, reopensAt = 100, move?: HeldOf<"limit">["move"]): HeldTurn => ({
        input: { conversationId, prompt, ...CLAUDE, account },
        reason: "limit",
        ran: true,
        reopensAt,
        ...opt("move", move),
    });

    // Two conversations held behind one account, both due at the same reset (100 s), and a pass whose start of c0 waits
    // for `releaseC0`, so a test can change c1's hold once `c0Starting` says the pass is busy.
    const twoHeld = async (account?: string, over: Partial<Services> = {}, { settings, move }: { settings?: Record<string, unknown>; move?: HeldOf<"limit">["move"] } = {}) => {
        const c0Starting = Promise.withResolvers<void>();
        const c0Started = Promise.withResolvers<void>();
        const at = await heldFleet({
            settings: settings ?? { turnBreaks: { limit: "resend" } },
            claude: ["acct-a", "acct-b", "acct-c"],
            // acct-b, which a person may pick for c1 while the pass is busy, refused another turn and reopens at 10 000 s.
            refusals: { claude: [claudeLimitRefusal({ account: "acct-b", resetsAt: 10_000, at: 150_000 })] },
            over,
        });
        const start = async (turn: TurnInput & { conversationId: string }) => {
            at.started.push(turn);
            if (turn.conversationId === "c0") {
                c0Starting.resolve();
                await c0Started.promise;
            }
            const outcome = await beginTurn(at.conversations, { conversationId: turn.conversationId, isolated: true, prompt: turn.prompt, profile: CLAUDE }, 200_000);
            return outcome === "begun" ? { id: `run-${turn.conversationId}`, async *frames() {} } : outcome;
        };
        Object.assign(at.services.turns, { start });
        await at.strand(limitHold("c0", "other work", account, undefined, move), 1_000);
        await at.strand(limitHold("c1", "old words", account, undefined, move), 1_000);
        return { ...at, c0Starting: c0Starting.promise, releaseC0: c0Started.resolve, runsOf: (id: string) => at.started.filter((turn) => turn.conversationId === id) };
    };

    it("leaves a hold replaced while the pass was busy elsewhere to fire at its own reset, never the words it replaced", async () => {
        const at = await twoHeld();
        const pass = at.tick(200_000);
        await at.c0Starting;
        // The person sends new words on c1 at the reset: their turn supersedes the old hold and is refused once more,
        // leaving a hold for the new words, booked at 300 s.
        await beginTurn(at.conversations, { conversationId: "c1", isolated: true, prompt: "new words", profile: CLAUDE }, 200_000);
        at.conversations.send("c1", { kind: "resume-superseded" });
        at.conversations.send("c1", { kind: "turn-held", held: limitHold("c1", "new words", undefined, 300) }, 200_100);
        await at.conversations.send("c1", { kind: "settle" }, 200_200).settled;

        at.releaseC0();
        await pass;
        expect(at.runsOf("c1")).toEqual([]);
        expect(at.held()).toMatchObject({ input: { prompt: "new words" }, fired: false, reopensAt: 300 });
        await at.tick(400_000);
        expect(at.runsOf("c1").map((turn) => turn.prompt)).toEqual([expect.stringMatching(/new words$/)]);
    });

    it("sends a hold re-pointed while the pass was busy on the picked account, at that account's reset", async () => {
        const at = await twoHeld("acct-a");
        const pass = at.tick(200_000);
        await at.c0Starting;
        // The person picks acct-b, spent too and back at 10 000 s (switch-account.ts, held-repointed).
        expect(at.conversations.send("c1", { kind: "held-repointed", account: "acct-b", carry: false }).reply).toBe(true);
        at.releaseC0();
        await pass;
        // The next pass reads acct-b's wall, and waits for it rather than for the refused account's reset.
        await at.tick(300_000);
        expect(at.runsOf("c1")).toEqual([]);
        expect(at.held()).toMatchObject({ onto: { account: "acct-b" }, fired: false });
        await at.tick(sendableAt(10_000));
        expect(at.runsOf("c1").map((turn) => turn.account)).toEqual(["acct-b"]);
    });

    describe("of a parent's paused children", () => {
        beforeEach(resetBudgetPlanner);
        afterEach(resetBudgetPlanner);

        // Room for one more turn's good start (7.5 points of the 10 past the owner's reserve; budget.ts LEAST_RUN_HOURS),
        // not for two. The first claim must count before its pulse appears.
        const nearlyFull = () => ({ "acct-a": claudeReading({ five_hour: { utilization: 80, resetsAt: Math.floor(Date.now() / 1000) + 3600 } }) });
        const pausedChildren = async (usage: Record<string, AccountUsage> = nearlyFull(), held?: Parameters<typeof twoHeld>[2]) => {
            const at = await twoHeld("acct-a", {
                accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => usage }),
                headroom: unstubbed<Services["headroom"]>("headroom", { refresh: async () => {} }),
                accountReach: async () => ACCOUNTS_ALL,
                runOuts: { read: async () => ({}), record: async () => {} },
                burnRates: {
                    ready: async () => {},
                    tokensPerPoint: () => 1_000_000,
                    modelPace: () => ({ tokensPerHour: 10_000_000, childHours: 1, opening: { hours: 1 } }),
                    reading: async () => {},
                    turnEnded: async () => {},
                },
            }, held);
            for (const id of ["c0", "c1"]) {
                at.conversations.holdings(CHILDREN).hold("parent", id, childRecordOf({ prompt: id, provider: "claude", model: "opus", account: "acct-a" }, 1), id);
            }
            at.releaseC0();
            return at;
        };

        it("keeps a second one booked at a shared reset until it fits alongside other work", async () => {
            const at = await pausedChildren();
            await at.tick(200_000);
            expect(at.started.map((turn) => turn.conversationId)).toEqual(["c0"]);
            expect(at.held()).toMatchObject({ fired: false, reopensAt: 100 });
            dropClaim("c0");
            await at.tick(230_000);
            expect(at.started.map((turn) => turn.conversationId)).toEqual(["c0", "c1"]);
        });

        // Refused together, every one was booked onto the account then best; the budget lets that one carry a single turn.
        it("moves a second one onto a third account when the one its move was booked onto is full", async () => {
            const soon = Math.floor(Date.now() / 1000) + 3600;
            const left = (used: number) => claudeReading({ five_hour: { utilization: used, resetsAt: soon } });
            const at = await pausedChildren({ "acct-a": left(100), "acct-b": left(80), "acct-c": left(80) }, { settings: { turnBreaks: { limit: "move" } }, move: { account: "acct-b", carry: false } });
            await at.tick(200_000);
            expect(at.started.map((turn) => [turn.conversationId, turn.account])).toEqual([["c0", "acct-b"], ["c1", "acct-c"]]);
        });

        it("says on a due one's row that it waits for room, not the hour that has passed", async () => {
            const at = await pausedChildren();
            const { conversations } = at;
            openSpawnedChild({ conversationId: "parent", conversations, subagentsDir: undefined }, { id: "c1" });
            noteSpawnedChild(conversations, "c1", { status: "paused", summary: "Paused.", error: "Limit reached. It runs again at 09:10 UTC.", wall: "Limit reached." });
            await at.tick(200_000);
            expect(conversations.holdings(ROSTER).get("c1")).toMatchObject({ status: "paused", wall: "Limit reached.", error: expect.stringMatching(/^Limit reached\. The sandbox runs this same turn again by itself as soon as there is room/u) });
        });

        it("checks a routed retry against the pool on file even if the refresh fails", async () => {
            const { services } = await pausedChildren();
            const usage = claudeReading({ five_hour: { utilization: 99, resetsAt: Math.floor(Date.now() / 1000) + 3600 } });
            const refresh = async () => {
                throw new Error("offline");
            };
            const pooled: Services = {
                ...services,
                headroom: unstubbed<Services["headroom"]>("headroom", { refresh }),
                cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {
                    accounts: async () => ({ codex: [{ name: "account.json", label: "account", usage }], grok: [], kimi: [], gemini: [] }),
                }),
            };
            const claim = await claimChildResume(pooled, { conversationId: "c0", prompt: "resume", agent: "codex", harness: "native", model: "gpt-6", account: "codex-subscription" });
            expect(claim.go).toBe(false);
        });

        it("keeps one behind the parent's live ceiling, and refunds a refused start its seat", async () => {
            const at = await pausedChildren();
            const seats = at.conversations.holdings(SEATS);
            const ceiling = delegationLimits(at.conversations).atOnce;
            seats.hold("parent", "parent", { live: ceiling, total: 31 });
            const attempts: string[] = [];
            const start = async (turn: { conversationId: string }) => {
                attempts.push(turn.conversationId);
                // Its seat is taken while it starts.
                expect(seats.get("parent")).toEqual({ live: ceiling, total: 31 });
                return "archived";
            };
            Object.assign(at.services.turns, { start });
            await at.tick(200_000);
            expect(attempts).toEqual([]);
            expect(at.held("c0")?.fired).toBe(false);
            seats.hold("parent", "parent", { live: ceiling - 1, total: 31 });
            await at.tick(230_000);
            expect(attempts).toEqual(["c0", "c1"]);
            expect(seats.get("parent")).toEqual({ live: ceiling - 1, total: 31 });
        });
    });
});

/* A turn the sandbox held at the door for a spent allowance (spent-door.ts) never reached the model: re-run as a refused
   turn's is, it would open a fresh session and drop everything its conversation had built, so it goes as a door's does.
   proud-meadow-86lu, 2026-10-26: one refused while going on by a summary keeps that summary (handoff-way.ts
   keptHandoffOf), whoever refused it, so the re-run writes one instead of opening fresh on the bare record. */
const KEPT: HandoffOffer = { suggested: "summary", basis: "size", summary: { tokens: 40_000, reads: 300_000 }, chosen: "summary" };
const DOOR = { ran: false, turnedAway: true, run: "run-held" } as const;
test.each<[string, Pick<HeldOf<"limit">, "ran" | "turnedAway" | "run" | "handoff">, ResumeReason, string | undefined, string[] | undefined]>([
    ["the sandbox's door goes again on its session, its unsent run left unseen", DOOR, "door", "thr-1", ["run-held"]],
    ["the provider opens fresh", { ran: false }, "refused", undefined, undefined],
    ["the provider goes as the summary it kept", { ran: false, handoff: KEPT }, "summarized", undefined, undefined],
    ["the sandbox's door goes as the summary it kept", { ...DOOR, handoff: KEPT }, "summarized", undefined, undefined],
])("a spent allowance's hold refused unread by %s", async (_, hold, resume, sessionId, unseenRuns) => {
    const at = await heldFleet({ settings: { turnBreaks: { limit: "resend" } } });
    await at.strand({ input: { conversationId: "c1", prompt: PROMPT, sessionId: "thr-1", agent: "codex", harness: "native" }, reason: "limit", reopensAt: 100, ...hold }, 1_000);
    await at.tick(200_000);
    expect(at.started.map((turn) => [turn.resume, turn.sessionId])).toEqual([[resume, sessionId]]);
    if (unseenRuns !== undefined) {
        expect(at.started[0]?.unseenRuns).toEqual(unseenRuns);
    }
});

/* A person's words the pass would let go by itself (a memory hold once room comes back, a booking whose time came) go
   onto the account they name; where the records call it spent with a reopening ahead, they are booked for that reopening
   instead of sent into a refusal (allowance-gate.ts). On 2026-10-17 a held message went out twice into refusals before
   anyone could book it, the second time turning the person's words into a held turn re-run hours later. A person's pick of
   the account outranks the records (spent-door.ts handPicked): booked all the same, the account a person knew had room
   after a limit reset was never tried (pebble-2mh3, 2026-11-12). */
describe.each(["memory-held", "booked for now"])("a person's words, %s", (kept) => {
    const ACCOUNT = { ...CLAUDE, account: "acct-b" };
    const REOPEN = NOW / 1000 + 8 * 60 * 60;

    // acct-b as the Claude reader files it, and when spent the refusal on file that alone proves it (its pools are rounded).
    const waiting = async (spent: boolean, picked = false) => {
        const at = await heldFleet({
            settings: { memoryPolicy: "resend" },
            claude: ["acct-b"],
            usage: { "acct-b": claudeReading({ five_hour: { utilization: spent ? 100 : 40, resetsAt: REOPEN } }, NOW) },
            refusals: { claude: spent ? [claudeLimitRefusal({ account: "acct-b", resetsAt: REOPEN, at: NOW - 60_000 })] : [] },
            // Memory has long been free: only the allowance can keep the words back.
            over: { resources: unstubbed<Services["resources"]>("resources", { roomSince: async () => NOW - 60 * 60_000 }) },
        });
        const speaker = { kind: "person", email: "owner@example.com" } as const;
        const turn = { conversationId: "c1", prompt: "Fix the images", ...ACCOUNT, ...(picked ? { accountPicked: true as const } : {}) };
        const item = { id: "m-1", voice: "person" as const, queuedAt: NOW, turn, ...(picked ? { speaker } : {}) };
        if (kept === "booked for now") {
            at.conversations.send("c1", { kind: "queue-scheduled", item, booking: { until: NOW - 1_000 } }, NOW - 60_000);
        } else {
            // Turned away for memory: the entry ends failed on the room code, the words held at the queue's head.
            await beginTurn(at.conversations, { conversationId: "c1", isolated: true, prompt: turn.prompt, profile: ACCOUNT }, NOW - 120_000);
            at.conversations.send("c1", { kind: "frame", frame: { kind: "error", code: "sandbox-memory-low", message: "Sandbox memory is low." } }, NOW - 120_000);
            await at.conversations.send("c1", { kind: "settle" }, NOW - 110_000).settled;
            at.conversations.send("c1", { kind: "queue-returned", items: [item] }, NOW - 110_000);
        }
        await at.tick(NOW);
        return at;
    };

    it("are booked for the reopen of the spent account they go on, and nothing is sent", async () => {
        const { conversations, drained } = await waiting(true);
        expect(drained).toEqual([]);
        // Booked as the reopen it is, on the account it waits out, so every window can tell it from a chosen time.
        expect(conversations.queued("c1")).toMatchObject({
            paused: "scheduled",
            items: [{ id: "m-1", until: sendableAt(REOPEN), reopenOf: { agent: "claude", account: "acct-b" } }],
        });
    });

    it.each([
        ["where their account has room", false, false],
        ["on a spent account the person picked by hand", true, true],
    ])("go %s", async (_, spent, picked) => {
        expect((await waiting(spent, picked)).drained).toEqual(["c1"]);
    });
});

/* A STRANDED CARD'S LANE FOLLOWS WHAT THE PASS WILL DO (2026-10-19). Three Codex conversations were answered "Send
   again" on one account; the one whose refusal named "try again at 1:53 PM" moved to Active, while the two refused minutes
   later with a bare 429 stayed in Attention: their holds had no instant, so the answer booked nothing and nothing ever
   would. Each beat now times such a hold once the records know its pool's reopen, and holds every card's booking, and a
   "resuming" card's promise, to what this pass will actually do. */
describe("a stranded card's lane follows what the pass will do", () => {
    const CODEX = { agent: "codex", harness: "native", account: "codex-subscription", model: "gpt-6.1-sol" } as const;
    const REOPEN = NOW / 1000 + 2 * 60 * 60;
    const turn = { conversationId: "c1", prompt: PROMPT, ...CODEX };
    type Fleet = Awaited<ReturnType<typeof heldFleet>>;

    const lane = ({ agents }: Fleet): string | undefined => {
        const summary = agents.get("c1");
        return summary === undefined ? undefined : laneOf(summary);
    };

    // Refused for a spent allowance, as classify-failure dresses it: held, with the reset where the refusal knew one.
    const refused = (at: Fleet, reopensAt?: number) => {
        const timed = reopensAt === undefined ? {} : { resetsAt: reopensAt, autoResume: "available" as const };
        return at.strand({ input: turn, reason: "limit", ran: true, ...(reopensAt === undefined ? {} : { reopensAt }) }, NOW - 120_000, {
            kind: "error",
            code: "rate_limit",
            message: "429",
            held: { ran: true },
            ...timed,
        });
    };

    it("times a hold refused with no reset once the records know its pool's reopen, so its Send again goes then", async () => {
        const sibling: ProviderRefusal = { at: NOW - 240_000, kind: "limit", message: "try again at 1:53 PM", model: CODEX.model, resetsAt: REOPEN };
        const at = await heldFleet({ settings: { turnBreaks: { limit: "resend" } }, refusals: { codex: [sibling] } });
        await refused(at);
        expect(lane(at)).toBe("attention");
        await at.tick(NOW);
        // Read off the records, never written back as the refusal's: the hold keeps what the refusal said, which was none.
        expect(at.held()).toMatchObject({ fired: false, reading: { at: sendableAt(REOPEN), reopensAt: REOPEN } });
        expect(at.held()?.reopensAt).toBeUndefined();
        expect(at.agents.get("c1")).toMatchObject({ limitResetsAt: REOPEN, next: { kind: "rerun", at: sendableAt(REOPEN) } });
        expect(lane(at)).toBe("active");
    });

    it("leaves a hold the records cannot time in Attention, where only a press sends it", async () => {
        const at = await heldFleet({ settings: { turnBreaks: { limit: "resend" } } });
        await refused(at);
        await at.tick(NOW);
        expect(lane(at)).toBe("attention");
    });

    // Only a conversation's own answer used to re-book its card; the sandbox-wide one, changed in Settings, left every
    // held card filed by the answer it had when its turn was refused, while the pass acted on the new one.
    it("re-files every held card within a beat when the sandbox-wide answer changes", async () => {
        const at = await heldFleet();
        await refused(at, REOPEN);
        for (const [limit, filed] of [["wait", "attention"], ["resend", "active"], ["wait", "attention"]] as const) {
            at.answer({ turnBreaks: { limit } });
            await at.tick(NOW);
            expect([limit, lane(at), at.agents.get("c1")?.next?.kind]).toEqual([limit, filed, limit === "resend" ? "rerun" : undefined]);
        }
    });

    // An armed stop reads "resuming", in Active. Answered "wait" afterwards, the pass returned before its rung for good,
    // and the card sat in Active with nothing ever to move it.
    it("withdraws a resuming card's promise once its answer is to wait, leaving the hold for a press", async () => {
        const at = await heldFleet({ settings: { turnBreaks: { stopped: "retry" } } });
        await at.strand({ input: turn, reason: "stopped", ran: true }, NOW - 120_000, { kind: "error", message: "stopped short", autoResume: "scheduled", held: { ran: true } });
        expect([at.agents.get("c1")?.status, lane(at)]).toEqual(["resuming", "active"]);
        at.answer({ turnBreaks: { stopped: "wait" } });
        await at.tick(NOW);
        expect([at.agents.get("c1")?.status, lane(at)]).toEqual(["error", "attention"]);
        expect(at.held()).toMatchObject({ reason: "stopped", fired: false });
    });
});

/* A TIME A PERSON GAVE THE HELD TURN IS THE ONLY ONE IT GOES AT (2026-12-27). A turn held at a limit until 20:00, under the
   answer to send it again, was put off to 21:00 from the chat: the pass fired it at 20:00 all the same, and the turn that
   started dropped the booking as moot. */
describe("a held turn whose Continue a person booked for later", () => {
    const REOPEN = NOW / 1000 + 25 * 60;
    const LATER = NOW + 90 * 60_000;
    const turn = { conversationId: "c1", prompt: PROMPT, ...CLAUDE };
    const HOLDS = {
        limit: { input: turn, reason: "limit", ran: true, reopensAt: REOPEN },
        stopped: { input: turn, reason: "stopped", ran: true },
        outage: { input: turn, reason: "outage", ran: true },
        memoryKill: { input: turn, reason: "stopped", ran: true, memoryKill: { reruns: 0 } },
    } as const satisfies Record<string, HeldTurn>;

    const bookedLater = async (hold: keyof typeof HOLDS) => {
        const at = await heldFleet({
            settings: { turnBreaks: { limit: "resend", stopped: "retry", outage: "retry" }, memoryKillPolicy: "resume" },
            // Memory has long been free, so only the booking can keep a memory kill back.
            over: { resources: unstubbed<Services["resources"]>("resources", { roomSince: async () => NOW - 60 * 60_000 }) },
        });
        await at.strand(HOLDS[hold], NOW - 120_000);
        const item = { id: "k-1", voice: "person" as const, queuedAt: NOW, turn: { ...turn, prompt: "" }, continues: true as const };
        await at.conversations.send("c1", { kind: "queue-scheduled", item, booking: { until: LATER } }, NOW).settled;
        return at;
    };

    it.each(Object.keys(HOLDS) as (keyof typeof HOLDS)[])("waits for that time behind a %s, past every clock of the sandbox's own", async (hold) => {
        const at = await bookedLater(hold);
        await at.tick(LATER - 60_000);
        expect([at.started, at.drained, at.held()?.fired]).toEqual([[], [], false]);
        expect(at.agents.get("c1")?.next).toEqual({ kind: "send", at: LATER, count: 1 });
        expect(await nextBookedSendAt(at.services)).toBe(LATER);
        await at.tick(LATER);
        expect(at.drained).toEqual(["c1"]);
    });

    it("goes at the reset again once the booking is taken back", async () => {
        const at = await bookedLater("limit");
        const [item] = at.conversations.queued("c1").items;
        at.conversations.send("c1", { kind: "queue-removed", id: "k-1", revision: item!.revision }, NOW);
        await at.tick(sendableAt(REOPEN));
        expect(at.started).toHaveLength(1);
    });

    // A job of the turn's that finishes past the reset reports to its conversation: opening a turn on that report took the
    // held turn's place, an hour before the time the person chose.
    it("keeps the sandbox's own words waiting with it, the window open or not", async () => {
        const at = await bookedLater("limit");
        at.conversations.send("c1", { kind: "queue-joined", item: { id: "w-1", voice: "sandbox", queuedAt: NOW, turn: { ...turn, prompt: "The build finished" } } }, NOW);
        expect(heldBehindLimit(at.conversations, "c1", ["sandbox"])).toBe(true);
        await at.tick(sendableAt(REOPEN) + 60_000);
        expect(at.drained).toEqual([]);
    });
});

/* NOTHING THE PASS SENDS GOES INTO AN ALLOWANCE THE RECORDS CALL SPENT (2026-10-19). Two conversations were moved from
   one spent Claude account to another; the pick judged the second open off its rounded reading, stored "now" on each
   hold, and the next beat sent both turns to be refused within seconds, while the composer counted down to 20:10. The
   pass now reads the allowance wall in front of where a hold goes before it sends it, whatever the hold stored. */
describe("the pass never sends a held turn into an allowance the records call spent", () => {
    const REOPEN = NOW / 1000 + 25 * 60;
    // acct-b as the Claude reader files it: every pool rounded, so the reading alone never proves it spent; the refusal
    // on file does, until the instant the provider named.
    const spentB = () =>
        heldFleet({
            settings: { turnBreaks: { limit: "resend", stopped: "retry" } },
            claude: ["acct-a", "acct-b"],
            usage: { "acct-b": claudeReading({ five_hour: { utilization: 100, resetsAt: REOPEN } }, NOW) },
            refusals: { claude: [claudeLimitRefusal({ account: "acct-b", resetsAt: REOPEN, at: NOW - 60_000, model: "opus" })] },
        });
    const turnOn = (account: string) => ({ conversationId: "c1", prompt: PROMPT, ...CLAUDE, account, model: "opus" });

    it("holds a turn re-pointed for now onto an account a refusal proves spent, and its card says when it really goes", async () => {
        const at = await spentB();
        const resetsAt = NOW / 1000 + 3_600;
        const frame = { kind: "error", code: "rate_limit", message: "Claude usage limit reached.", held: { ran: true }, resetsAt, autoResume: "scheduled" } as const;
        await at.strand({ input: turnOn("acct-a"), reason: "limit", ran: true, reopensAt: resetsAt }, NOW - 120_000, frame);
        // A pick that read acct-b as open put "now" on the hold, as switch-account.ts did before 2026-10-19.
        const open = { at: NOW, reopensAt: reopenedBy(NOW), openSince: NOW };
        expect(at.conversations.send("c1", { kind: "held-repointed", account: "acct-b", carry: true, reading: open }).reply).toBe(true);
        expect(at.agents.get("c1")).toMatchObject({ next: { kind: "rerun", at: NOW } });

        await at.tick(NOW);
        expect(at.started).toEqual([]);
        expect(at.held()).toMatchObject({ fired: false, onto: { account: "acct-b" } });
        expect(at.agents.get("c1")).toMatchObject({ next: { kind: "rerun", at: sendableAt(REOPEN) } });
        await at.tick(sendableAt(REOPEN));
        expect(at.started.map((turn) => turn.account)).toEqual(["acct-b"]);
    });

    it("holds a stopped turn's due rung while the account it goes on is spent, and sends it once that reopens", async () => {
        const at = await spentB();
        await at.strand({ input: turnOn("acct-b"), reason: "stopped", ran: true }, NOW - 120_000);
        await at.tick(NOW);
        expect(at.started).toEqual([]);
        expect(at.held()).toMatchObject({ reason: "stopped", fired: false, tries: 0 });
        await at.tick(REOPEN * 1000 + 1_000);
        expect(at.started.map((turn) => turn.account)).toEqual(["acct-b"]);
    });
});

/* A TURN THAT REACHED ITS OWN CEILING IS NEVER RE-RUN BY A CLOCK (2026-11). A turn-cap or an incomplete ending is held for
   a person's press (held-turn.ts pressOnly): a ladder sending it again by itself is the runaway the ceiling exists to
   stop. An ordinary stop, a death nothing coded, still climbs the ladder its conversation's answer arms. */
test("a stopped turn held for a press alone is never sent by the pass, while an ordinary stop's rung still goes", async () => {
    const at = await heldFleet({ settings: { turnBreaks: { stopped: "retry" } } });
    const stopped = (conversationId: string) => ({ input: { conversationId, prompt: PROMPT, ...CLAUDE }, reason: "stopped", ran: true }) as const;
    await at.strand({ ...stopped("c-press"), pressOnly: true }, NOW - 120_000, { kind: "error", code: "turn-cap", message: "Stopped short.", autoResume: "available", held: { ran: true } });
    await at.strand(stopped("c-ladder"), NOW - 120_000);
    await at.tick(NOW);
    // An hour on, past every rung the ladder has: still held, still unfired, and not given up on as a spent ladder.
    await at.tick(NOW + 60 * 60_000);
    expect(at.started.map((turn) => turn.conversationId)).toEqual(["c-ladder"]);
    expect(at.held("c-press")).toMatchObject({ reason: "stopped", pressOnly: true, fired: false });
    expect(at.agents.get("c-press")).toMatchObject({ status: "error", failureCode: "turn-cap" });
});
