import type { AgentNext } from "../../schemas/agent-next.js";
import { AgentStatusSchema } from "../../schemas/agents.js";
import { type ChatOffer, type ChatSituation, ChatStateSchema, offerOf } from "../../schemas/chat-state.js";
import type { TurnEnding } from "../../events/transcript.js";
import { type ChatFacts, chatStateOf, wordsWait } from "./chat-situation.js";

/* WHAT A CHAT OFFERS IN EVERY SITUATION, AS ONE TABLE. Each status, against each way its last turn can have ended, each
   thing that can carry it on by itself, and with or without a run, a question and a hold a press would go on from. The
   rules below hold for all of them; the table after pins what each situation is called and offers. */

const ENDINGS: readonly (TurnEnding | undefined)[] = [
    undefined,
    { reason: "stopped" },
    { reason: "stopped", held: { ran: true, pressOnly: true } },
    { reason: "limit", resetsAt: 1_800_000_000 },
    { reason: "limit", resetsAt: 1_800_000_000, held: { ran: false } },
    { reason: "outage" },
    { reason: "flagged", held: { ran: true } },
];
const NEXTS: readonly (AgentNext | undefined)[] = [
    undefined,
    { kind: "rerun", at: 1_800_000_000_000 },
    { kind: "room" },
    { kind: "send", at: 1_800_000_000_000, count: 1 },
    { kind: "land", after: "other", count: 1 },
];

const everyFacts = (): readonly ChatFacts[] =>
    AgentStatusSchema.options.flatMap((status) =>
        ENDINGS.flatMap((ending) =>
            NEXTS.flatMap((next) =>
                [undefined, "run-1"].flatMap((run) =>
                    [undefined, "ask-1"].flatMap((asks) => [undefined, { id: "turn-1" }].map((continues): ChatFacts => ({ status, ending, next, run, asks, continues }))),
                ),
            ),
        ),
    );

test("every combination has one situation, and offers only what works there", () => {
    const broken: string[] = [];
    const all = everyFacts();
    for (const facts of all) {
        const chat = chatStateOf(facts);
        const kinds = chat.offers.map((offer) => offer.kind);
        const rules: readonly (readonly [string, boolean])[] = [
            ["does not survive the wire", JSON.stringify(ChatStateSchema.parse(chat)) !== JSON.stringify(chat)],
            ["the same press twice", new Set(kinds).size !== kinds.length],
            ["a Stop beside a Continue", kinds.includes("stop") && kinds.includes("continue")],
            ["a Stop with no run to end", kinds.includes("stop") && facts.run === undefined],
            ["a Stop over a turn already ending", chat.situation === "ending" && kinds.length > 0],
            ["an answer nothing asks for", kinds.includes("answer") && facts.status !== "awaiting"],
            ["a Continue the sandbox would refuse", kinds.includes("continue") && facts.continues === undefined],
            ["a Continue over a turn that runs", kinds.includes("continue") && ["running", "awaiting", "stopping", "dismissing"].includes(facts.status)],
            ["a press over finished work", chat.situation === "idle" && kinds.length > 0],
            ["an ending over a turn that runs or finished", chat.ending !== undefined && ["idle", "working", "asking", "ending"].includes(chat.situation)],
            ["stopped with something set to carry it on", chat.situation === "stopped" && facts.next !== undefined],
            ["stopped with nothing to go on from", chat.situation === "stopped" && chat.ending === undefined],
        ];
        broken.push(...rules.filter(([, bad]) => bad).map(([rule]) => `${rule}: ${JSON.stringify(facts)}`));
    }
    expect(broken).toEqual([]);
    expect(all).toHaveLength(AgentStatusSchema.options.length * ENDINGS.length * NEXTS.length * 8);
});

const RERUN: AgentNext = { kind: "rerun", at: 1_800_000_000_000 };
const LIMIT: TurnEnding = { reason: "limit", resetsAt: 1_800_000_000, held: { ran: true } };
const HOLD = { id: "turn-1" };

test.each<readonly [string, ChatFacts, ChatSituation, readonly ChatOffer["kind"][]]>([
    ["finished", { status: "idle" }, "idle", []],
    ["finished work that will not merge", { status: "conflict" }, "idle", []],
    ["finished, with a message booked", { status: "landed", next: { kind: "send", at: 1, count: 1 } }, "idle", []],
    ["running", { status: "running", run: "r" }, "working", ["stop"]],
    ["running on a runner with no run named yet", { status: "running" }, "working", []],
    ["asking a question", { status: "awaiting", run: "r", asks: "q" }, "asking", ["answer", "stop"]],
    ["just stopped", { status: "stopping", run: "r" }, "ending", []],
    ["question waved away", { status: "dismissing", run: "r" }, "ending", []],
    ["stopped by hand", { status: "stopped", ending: { reason: "stopped" }, continues: HOLD }, "stopped", ["continue"]],
    ["killed by a restart", { status: "interrupted", ending: { reason: "stopped" }, continues: HOLD }, "stopped", ["continue"]],
    ["out of allowance, nobody asked to wait it out", { status: "error", ending: LIMIT, continues: HOLD }, "stopped", ["continue"]],
    ["out of allowance, goes at the reset", { status: "error", ending: LIMIT, next: RERUN, continues: HOLD }, "waiting", ["continue"]],
    ["held for memory", { status: "error", next: { kind: "room" } }, "waiting", []],
    ["provider down, retried by itself", { status: "resuming", ending: { reason: "outage" }, next: RERUN, continues: HOLD }, "returning", ["continue"]],
    ["sign-in being renewed", { status: "resuming" }, "returning", []],
    ["sign-in refused, message held", { status: "error" }, "blocked", []],
    ["failed twice the same way", { status: "error", continues: HOLD }, "blocked", ["continue"]],
])("%s", (_name, facts, situation, offers) => {
    const chat = chatStateOf(facts);
    expect([chat.situation, chat.offers.map((offer) => offer.kind)]).toEqual([situation, [...offers]]);
});

test("a message waits exactly while a turn runs, unwinds or is being brought back", () => {
    const waits = AgentStatusSchema.options.filter((status) => wordsWait(chatStateOf({ status })));
    expect(waits).toEqual(AgentStatusSchema.options.filter((status) => ["running", "awaiting", "stopping", "dismissing", "resuming"].includes(status)));
});

test("a press is found by its kind, with what it names", () => {
    const chat = chatStateOf({ status: "error", ending: LIMIT, continues: { id: "turn-1", restsUntil: 5 } });
    expect(offerOf(chat, "continue")).toEqual({ kind: "continue", id: "turn-1", restsUntil: 5 });
    expect(offerOf(chat, "stop")).toBeUndefined();
    expect(offerOf(undefined, "stop")).toBeUndefined();
});
