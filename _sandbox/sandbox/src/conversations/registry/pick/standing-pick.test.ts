import type { ResumeRouting } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { HeldTurn } from "../../../agent/run/turn/holds/held-turn.js";
import type { ConversationTurn } from "../../../seams/turn-starter.js";
import type { StoredProfile } from "../agents-store.js";
import { cutTurnOnPick, nextProfile, onStandingPick, pickedRouting, pickOf, type StandingPick, standingAt } from "./standing-pick.js";

// What a person picked for a conversation's next turn, laid over that turn whoever starts it. Everything here is by value;
// where each kind of turn meets the pick is standing-pick-turns.test.ts's.

const AT = 1_700_000_000_000;
const CLAUDE_B: StandingPick = { provider: "claude", harness: "native", model: "claude-opus-5-5", effort: "high", account: "acct-b", at: AT };
const CODEX: StandingPick = { provider: "codex", harness: "native", model: "gpt-6", at: AT };
const ON_A: StoredProfile = { provider: "claude", harness: "native", account: "acct-a", model: "claude-sonnet-5-5", effort: "low" };

test("a pick replaces the one before it and is told from it, even within one millisecond", () => {
    const first = standingAt({ agent: "claude", harness: "native", account: "acct-b" }, undefined, AT);
    const second = standingAt({ agent: "codex", harness: "native" }, first, AT);
    expect([first.at, second.at]).toEqual([AT, AT + 1]);
    // Nothing of the first is left in the second, and what goes out on the card never says when it was made.
    expect(pickOf(second)).toEqual({ agent: "codex", harness: "native" });
    expect(standingAt({ agent: "claude", harness: "native" }, second, AT + 500).at).toBe(AT + 500);
});

test.each<[string, StoredProfile, StandingPick | undefined, StoredProfile]>([
    ["nothing picked is the record", ON_A, undefined, ON_A],
    ["an account of the same provider keeps the model", ON_A, { provider: "claude", harness: "native", account: "acct-b", at: AT }, { ...ON_A, account: "acct-b" }],
    ["a model alone keeps the account, and not the old model's effort", ON_A, { provider: "claude", harness: "native", model: "claude-opus-5-5", at: AT }, { provider: "claude", harness: "native", account: "acct-a", model: "claude-opus-5-5" }],
    ["another provider keeps neither account, model nor effort", ON_A, { provider: "codex", harness: "native", at: AT }, { provider: "codex", harness: "native" }],
])("the next turn that names nothing runs on the record with the pick over it: %s", (_name, profile, pick, next) => {
    expect(nextProfile({ profile, pick })).toEqual(next);
});

const turn = (over: Partial<ConversationTurn> = {}): ConversationTurn => ({ conversationId: "c1", prompt: "go", ...over });

describe("a turn on the pick for whatever it does not itself name", () => {
    const NO_MODEL: StandingPick = { provider: "claude", harness: "native", account: "acct-b", at: AT };
    test.each<[string, StandingPick | undefined, Partial<ConversationTurn>, Partial<ConversationTurn>]>([
        ["no pick stands: as it was sent", undefined, { model: "claude-sonnet-5-5" }, { model: "claude-sonnet-5-5" }],
        [
            "it names nothing: all of the pick, its account picked by hand",
            CLAUDE_B,
            {},
            { agent: "claude", harness: "native", model: "claude-opus-5-5", effort: "high", account: "acct-b", accountPicked: true, pick: { at: AT, account: true } },
        ],
        [
            "the pick names no model: the conversation's own, with its effort, as a wake runs on",
            NO_MODEL,
            {},
            { agent: "claude", harness: "native", model: "claude-sonnet-5-5", effort: "low", account: "acct-b", accountPicked: true, pick: { at: AT, account: true } },
        ],
        [
            "it names its account, which wins, and takes the rest",
            CLAUDE_B,
            { agent: "claude", harness: "native", account: "acct-c", accountPicked: true },
            { agent: "claude", harness: "native", model: "claude-opus-5-5", effort: "high", account: "acct-c", accountPicked: true, pick: { at: AT } },
        ],
        [
            "it names its model, which wins, and the picked model's effort does not follow it",
            CLAUDE_B,
            { agent: "claude", harness: "native", model: "claude-haiku-5" },
            { agent: "claude", harness: "native", model: "claude-haiku-5", account: "acct-b", accountPicked: true, pick: { at: AT, account: true } },
        ],
        [
            "it names another provider, and takes nothing of the pick",
            CLAUDE_B,
            { agent: "codex", harness: "native", model: "gpt-6" },
            { agent: "codex", harness: "native", model: "gpt-6", pick: { at: AT } },
        ],
        // The wire's default provider is Claude, so a model or an account sent with no provider is one of Claude's.
        ["it names a model and no provider: that model's, not the picked provider's", CODEX, { model: "claude-haiku-5" }, { model: "claude-haiku-5", pick: { at: AT } }],
        ["the pick names no account: the conversation's own, not a hand pick", CODEX, {}, { agent: "codex", harness: "native", model: "gpt-6", pick: { at: AT } }],
        // A window that sends the pick back with its message: the same account, still the person's.
        [
            "it names the picked account by hand itself",
            CLAUDE_B,
            { agent: "claude", harness: "native", account: "acct-b", accountPicked: true },
            { agent: "claude", harness: "native", model: "claude-opus-5-5", effort: "high", account: "acct-b", accountPicked: true, pick: { at: AT, account: true } },
        ],
        // A blank is what a form sends for a field left alone.
        ["a blank model or account names nothing", CODEX, { model: "", account: "" }, { agent: "codex", harness: "native", model: "gpt-6", account: "", pick: { at: AT } }],
    ])("%s", (_name, pick, named, runs) => {
        const entry = { profile: ON_A, ...(pick === undefined ? {} : { pick }) };
        const laid = onStandingPick(turn(named), entry);
        expect(laid).toEqual(turn(runs));
        // Laid at admission for the session, and again as the run is routed: the second time changes nothing.
        expect(onStandingPick(laid, entry)).toEqual(laid);
    });

    // A queued turn can carry the mark of a pick since spent, or replaced, by another turn.
    test("the mark of an older pick is taken off", () => {
        const stale = { pick: { at: 5, account: true } } as const;
        expect(onStandingPick(turn(stale), undefined)).toEqual(turn());
        expect(onStandingPick(turn({ ...stale, agent: "claude" }), { profile: ON_A })).toEqual(turn({ agent: "claude" }));
    });

    test("with no pick, a follow-up that names nothing stays on the conversation's own provider, model and effort", () => {
        const profile: StoredProfile = { provider: "endpoint/gemini", harness: "native", model: "gemini-3.5-flash-lite", effort: "high" };
        const own = turn({ agent: "endpoint/gemini", harness: "native", model: "gemini-3.5-flash-lite", effort: "high" });
        expect(onStandingPick(turn({ model: "" }), { profile })).toEqual(own);
        expect(onStandingPick(own, { profile })).toEqual(own);
        // Its first message has no record yet, and a model named alone is one of Claude's, the wire's default.
        expect(onStandingPick(turn(), undefined)).toEqual(turn());
        expect(onStandingPick(turn({ model: "claude-haiku-5" }), { profile })).toEqual(turn({ model: "claude-haiku-5" }));
        // A role's turn is left for the model the role pins.
        expect(onStandingPick(turn({ runRole: "loop-iteration" }), { profile })).toEqual(turn({ runRole: "loop-iteration" }));
    });
});

describe("where a held turn goes again when nobody says otherwise", () => {
    const held = (over: Partial<HeldTurn> = {}): HeldTurn => ({ input: turn({ agent: "claude", harness: "native", account: "acct-a" }), ...over }) as HeldTurn;

    test.each<[string, StandingPick | undefined, HeldTurn, ResumeRouting | undefined]>([
        ["nothing picked: where it was refused", undefined, held(), undefined],
        [
            "the picked account, as the person's, in the same session",
            CLAUDE_B,
            held(),
            { agent: "claude", harness: "native", model: "claude-opus-5-5", effort: "high", account: "acct-b", accountPicked: true, carry: true },
        ],
        [
            "a model alone stays on the account the record holds, which is not a hand pick",
            { provider: "claude", harness: "native", model: "claude-opus-5-5", at: AT },
            held(),
            { agent: "claude", harness: "native", model: "claude-opus-5-5", account: "acct-a", carry: true },
        ],
        ["another provider takes no account along", CODEX, held(), { agent: "codex", harness: "native", model: "gpt-6", carry: true }],
    ])("%s", (_name, pick, record, routing) => {
        expect(pickedRouting({ profile: ON_A, ...(pick === undefined ? {} : { pick }) }, record)).toEqual(routing);
    });

    test("a hold that offers a choice of ways on is asked how the session goes, not told", () => {
        const offered = held({ handoff: { tokens: 400_000 } } as unknown as Partial<HeldTurn>);
        expect(pickedRouting({ profile: ON_A, pick: CLAUDE_B }, offered)).not.toHaveProperty("carry");
    });

    test("a conversation not on record has no pick", () => {
        expect(pickedRouting(undefined, held())).toBeUndefined();
    });
});

describe("a turn the daemon sends again by its own copy", () => {
    // What the turn ran on, copied whole, with the session it was cut in.
    const cut = turn({ agent: "claude", harness: "native", model: "claude-sonnet-5-5", effort: "low", account: "acct-a", accountPicked: true, sessionId: "s-1", resumeAt: "u-9", resume: "restart" });

    test.each<[string, StandingPick | undefined, Partial<ConversationTurn>]>([
        ["no pick: exactly as it ran", undefined, cut],
        [
            "an account of its provider, in the session it was cut in",
            { provider: "claude", harness: "native", account: "acct-b", at: AT },
            { agent: "claude", harness: "native", model: "claude-sonnet-5-5", effort: "low", account: "acct-b", accountPicked: true, sessionId: "s-1", resumeAt: "u-9", resume: "restart" },
        ],
        [
            // The account the copy names is what the turn ran on, which nobody picked for the next one.
            "a model alone: its account stays, and is no hand pick",
            { provider: "claude", harness: "native", model: "claude-opus-5-5", at: AT },
            { agent: "claude", harness: "native", model: "claude-opus-5-5", account: "acct-a", sessionId: "s-1", resumeAt: "u-9", resume: "restart" },
        ],
        ["another provider: a session of its own", CODEX, { agent: "codex", harness: "native", model: "gpt-6", resume: "restart" }],
    ])("%s", (_name, pick, runs) => {
        expect(cutTurnOnPick(cut, pick)).toEqual(turn(runs));
    });
});
