import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AccountUsage, ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { claudeLimitRefusal, claudeReading } from "../claude/claude-usage.testing.js";
import { unstubbed } from "@intentic/testing";
import { services } from "../../../harness/route-services.testing.js";
import type { Services } from "../../../composition.js";
import { beginTurn } from "../../../conversations/actor/conversation-actors.testing.js";
import { conversationEntry } from "../../../conversations/registry/agents-store.testing.js";
import type { ConversationState } from "../../../conversations/actor/conversation-state.js";
import { onHeldRepointed } from "../../../conversations/actor/decide/held-decide.js";
import { limitBooking, reopenedBy, sendableAt } from "../../../conversations/actor/limit-booking.js";
import { switchAccount } from "./switch-account.js";

// The one command that moves who pays. A conversation's account is the daemon's record; this is the only write to it
// besides the session frame of a turn that ran.

const ID = "conv-switch";
const T0 = 1_700_000_000_000;

// A conversation that ran one turn on `acct-a`, its session `s-1` minted there.
const ranOnce = async (deps: Services): Promise<void> => {
    await beginTurn(deps.conversations, { conversationId: ID, prompt: "go", isolated: false, profile: { agent: "claude", harness: "native", account: "acct-a" } }, T0);
    const frame: AgentEvent = { kind: "session", sessionId: "s-1", account: "acct-a" };
    deps.conversations.send(ID, { kind: "frame", frame }, T0);
    await deps.conversations.send(ID, { kind: "settle" }, T0).settled;
};

// The session is the conversation's, not the account's: the model keeps everything and re-reads it once on the other
// account. THE FAILURE THIS PREVENTS: a pick off a refused account opened a fresh session from the record, which keeps
// far less, after the cache had long gone cold anyway (2026-10-28).
test("re-points the conversation and carries its session to the other account", async () => {
    const deps = services();
    await ranOnce(deps);
    expect(deps.agents.entry(ID)?.sessionId).toBe("s-1");
    expect(await switchAccount(deps, { conversationId: ID, account: "acct-b" })).toEqual({ kind: "moved" });
    expect([deps.agents.entry(ID)?.profile.account, deps.agents.entry(ID)?.sessionId]).toEqual(["acct-b", "s-1"]);
    expect(deps.agents.get(ID)?.account).toBe("acct-b");
});

test("retires the session only when asked not to carry it, and never when the account does not change", async () => {
    const fresh = services();
    await ranOnce(fresh);
    await switchAccount(fresh, { conversationId: ID, account: "acct-b", carry: false });
    expect([fresh.agents.entry(ID)?.profile.account, fresh.agents.entry(ID)?.sessionId]).toEqual(["acct-b", undefined]);
    const same = services();
    await ranOnce(same);
    await switchAccount(same, { conversationId: ID, account: "acct-a", carry: false });
    expect(same.agents.entry(ID)?.sessionId).toBe("s-1");
});

test("refuses a conversation it does not know, and one whose turn is running", async () => {
    const deps = services();
    expect(await switchAccount(deps, { conversationId: "nobody", account: "acct-b" })).toEqual({ kind: "unknown" });
    await beginTurn(deps.conversations, { conversationId: ID, prompt: "go", isolated: false, profile: { agent: "claude", harness: "native", account: "acct-a" } }, T0);
    expect(await switchAccount(deps, { conversationId: ID, account: "acct-b" })).toEqual({ kind: "busy" });
    expect(deps.agents.entry(ID)?.profile.account).toBe("acct-a");
});

// A key has no accounts. A sign-in's account moved onto a conversation that runs on one wrote the key's provider with the
// sign-in's account pinned, and the Continue booked next waited for the sign-in's reopen to go on the spent key
// (2026-11-07): the move is refused, and the conversation stays as it was.
test("refuses to move a conversation that runs on an API key onto an account", async () => {
    const deps = services();
    await beginTurn(deps.conversations, { conversationId: ID, prompt: "go", isolated: false, profile: { agent: "endpoint/anthropic-2", harness: "native" } }, T0);
    await deps.conversations.send(ID, { kind: "settle" }, T0).settled;
    expect(await switchAccount(deps, { conversationId: ID, account: "acct-b" })).toEqual({ kind: "keyed" });
    expect(deps.agents.entry(ID)?.profile).toMatchObject({ provider: "endpoint/anthropic-2" });
    expect(deps.agents.entry(ID)?.profile.account).toBeUndefined();
    expect(deps.agents.entry(ID)?.profile.accountPin).toBeUndefined();
});

// What the daemon's verdict on an account is judged from (serviceability.ts): both accounts connected, no seat marks,
// the reading, and the refusals on file.
// SAFETY: the verdict reads only an account's id; the rest of a stored row is the store's own business.
const ACCOUNTS = [{ id: "acct-a", label: "a" }, { id: "acct-b", label: "b" }] as OauthAccount[];
const verdictOf = (usage: Record<string, AccountUsage>, refusals: readonly ProviderRefusal[]) => ({
    accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => usage }),
    claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", { list: async () => [...ACCOUNTS] }),
    claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { read: async () => ({}) }),
    providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({ claude: refusals }) }),
    cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {}),
    providerAccounts: async () => [],
    logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {} }),
});

test("asked to run, a held turn runs again at once on the account named, carried when asked", async () => {
    const pressed: unknown[] = [];
    const reopened: string[] = [];
    const sent: unknown[] = [];
    const pinned: unknown[] = [];
    const deps = {
        agents: unstubbed<Services["agents"]>("agents", {
            entry: () => conversationEntry({ id: ID }),
            clearArchived: async (ids) => void reopened.push(...ids),
            switchAccount: async (id, account, limit, pin) => {
                pinned.push({ id, account, limit, pin });
                return undefined;
            },
        }),
        conversations: unstubbed<Services["conversations"]>("conversations", {
            state: () => ({ resume: { held: { input: { conversationId: ID, prompt: "go", agent: "claude", harness: "native", account: "acct-a" }, reason: "limit", ran: true } } }) as never,
            send: (_id, event) => {
                sent.push(event);
                return { settled: Promise.resolve(), reply: undefined } as never;
            },
        }),
        turns: unstubbed<Services["turns"]>("turns", {
            resume: async (_id, routing) => {
                pressed.push({ routing });
                return { id: "run-2" } as never;
            },
        }),
        claudeSeatCheck: unstubbed<Services["claudeSeatCheck"]>("claudeSeatCheck", { recheck: async () => true }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {}),
        ...verdictOf({}, []),
    };
    expect(await switchAccount(deps, { conversationId: ID, account: "acct-b", carry: true, run: true })).toEqual({ kind: "moved", run: "run-2" });
    // A person's pick, so the re-run goes there even where the records call the account spent (turn-facts.ts accountRouteOf).
    expect(pressed).toEqual([{ routing: { agent: "claude", harness: "native", account: "acct-b", accountPicked: true, carry: true } }]);
    // A person's press reopens a conversation archived since the turn was held, at this door: the engine refuses every
    // archived one.
    expect(reopened).toEqual([ID]);
    // What their words wait with goes on the account the press named, too, as the person's pick.
    expect(sent).toEqual([{ kind: "queue-rerouted", routing: { agent: "claude", harness: "native", account: "acct-b", accountPicked: true } }]);
    // And the conversation is pinned there: a person chose it.
    expect(pinned).toEqual([{ id: ID, account: "acct-b", limit: undefined, pin: { at: expect.any(Number) } }]);
});

// A person's pick is kept while the cache is cold, where an account the sandbox chose is re-placed on the roomiest one
// (account-placement.ts). The pin names its account, so any later move elsewhere, the sandbox's included, lifts it.
test("a person's pick pins the conversation to the account, and a move elsewhere lifts the pin", async () => {
    const deps = services();
    await ranOnce(deps);
    expect(deps.agents.entry(ID)?.profile.accountPin).toBeUndefined();
    await switchAccount(deps, { conversationId: ID, account: "acct-b" }, T0 + 1);
    expect(deps.agents.entry(ID)?.profile.accountPin).toEqual({ account: "acct-b", at: T0 + 1 });
    // A turn that binds its session on the pinned account keeps it.
    await beginTurn(deps.conversations, { conversationId: ID, prompt: "on", isolated: false, profile: { agent: "claude", harness: "native" } }, T0 + 2);
    deps.conversations.send(ID, { kind: "frame", frame: { kind: "session", sessionId: "s-2", account: "acct-b" } }, T0 + 2);
    await deps.conversations.send(ID, { kind: "settle" }, T0 + 2).settled;
    expect(deps.agents.entry(ID)?.profile).toMatchObject({ account: "acct-b", accountPin: { account: "acct-b", at: T0 + 1 } });
    // The sandbox moving it off an account that cannot serve lifts it.
    await deps.agents.switchAccount(ID, "acct-a");
    expect(deps.agents.entry(ID)?.profile).toMatchObject({ account: "acct-a" });
    expect(deps.agents.entry(ID)?.profile.accountPin).toBeUndefined();
});

// Everything a person's words wait with follows the pick: a message the door refused (an expired account), and one booked
// for later. Left on the account they were sent with, a memory release or a booking's time sent them on the account the
// person had just moved off (2026-10-17). Each keeps its own model, and nothing goes out: a pick is never a press.
test("a pick re-points the words that wait, held and booked, and sends none of them", async () => {
    const deps = services();
    await ranOnce(deps);
    const turn = (prompt: string) => ({ conversationId: ID, prompt, agent: "claude" as const, harness: "native" as const, account: "acct-a", model: "opus" });
    deps.conversations.send(ID, { kind: "queue-returned", items: [{ id: "held", voice: "person", queuedAt: T0, turn: turn("refused at the door") }] }, T0);
    deps.conversations.send(ID, { kind: "queue-scheduled", item: { id: "later", voice: "person", queuedAt: T0, turn: turn("at five") }, booking: { until: T0 + 3_600_000 } }, T0);
    deps.conversations.send(ID, { kind: "queue-joined", item: { id: "wake", voice: "sandbox", queuedAt: T0, turn: turn("a watch fired") } }, T0);
    expect(await switchAccount(deps, { conversationId: ID, account: "acct-b" })).toEqual({ kind: "moved" });
    const queue = deps.conversations.queued(ID);
    expect(queue.items.map((item) => [item.id, item.turn.account, item.turn.model])).toEqual([
        ["held", "acct-b", "opus"],
        ["later", "acct-b", "opus"],
        // The sandbox's own words take the conversation's routing when they go (onCurrentRouting), never their own.
        ["wake", "acct-a", "opus"],
    ]);
    // Still held and still booked: the pick let nothing go.
    expect(queue.paused).toBe("refused");
    expect(queue.items.find((item) => item.id === "later")?.until).toBe(T0 + 3_600_000);
    // A second pick of the same account changes nothing, and writes nothing.
    const revision = queue.revision;
    await switchAccount(deps, { conversationId: ID, account: "acct-b" });
    expect(deps.conversations.queued(ID).revision).toBe(revision);
});

// A pick in the model picker moves the conversation and nothing else: a turn held by a limit, a stop or a memory
// refusal stays held until a press asks for it, never started by the pick itself. A limit hold's booking follows the
// pick, though: it re-runs on the picked account at that account's reopen, and the card's reset says the same instant.
const heldOnPick = (usage: Record<string, AccountUsage>, refusals: readonly ProviderRefusal[] = []) => {
    const pressed: unknown[] = [];
    const moved: [string, { readonly resetsAt?: number; readonly booking?: { readonly at: number } } | undefined][] = [];
    const sent: unknown[] = [];
    // The refused account's hold, re-pointed by the actor's own rule (held-decide.ts onHeldRepointed), since the booking
    // the pick leaves is read back off the hold the pick made.
    // SAFETY: switchAccount and onHeldRepointed read only the phase and the held-turn records of the state.
    let state = {
        phase: { kind: "idle" },
        resume: {
            held: {
                input: { conversationId: ID, prompt: "go", agent: "claude", harness: "native", account: "acct-a", model: "opus" },
                reason: "limit",
                ran: false,
                reopensAt: 1_700_020_000,
                recordedAt: T0 - 60_000,
                fired: false,
                tries: 0,
            },
            authFiring: false,
            stopTries: 0,
        },
    } as ConversationState;
    const deps = {
        agents: unstubbed<Services["agents"]>("agents", {
            entry: () => conversationEntry({ id: ID }),
            switchAccount: async (_id, account, limit) => {
                moved.push([account, limit]);
                return undefined;
            },
        }),
        conversations: unstubbed<Services["conversations"]>("conversations", {
            state: () => state,
            send: (_id, event) => {
                sent.push(event);
                if (event.kind === "held-repointed") {
                    state = onHeldRepointed(state, event).state;
                }
                // SAFETY: switchAccount reads neither the reply nor the settlement of a repoint beyond awaiting it.
                return { settled: Promise.resolve(), reply: true } as never;
            },
        }),
        // SAFETY: the booking reads only the sandbox-wide answer to a spent allowance.
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => ({ mode: "hands-on", turnBreaks: { limit: "resend" } }) as never }),
        turns: unstubbed<Services["turns"]>("turns", {
            resume: async (_id, routing) => {
                pressed.push(routing);
                return { id: "run-2" } as never;
            },
        }),
        claudeSeatCheck: unstubbed<Services["claudeSeatCheck"]>("claudeSeatCheck", { recheck: async () => true }),
        ...verdictOf(usage, refusals),
    };
    return { deps, pressed, moved, sent };
};

// acct-b as the Claude reader files it (claude-usage.testing.ts): every pool rounded, so a full one reads at the line, and
// the refusal on file is what proves it spent until the reopen it named.
const REOPEN_B = 1_700_005_000;
const FULL_B = claudeReading({ five_hour: { utilization: 100, resetsAt: REOPEN_B } }, T0);
const REFUSED_B = claudeLimitRefusal({ account: "acct-b", resetsAt: REOPEN_B, at: T0 - 60_000, model: "opus" });

// Due at the pick, to the second: what a booking for now reads as, whatever the grace a provider's reset waits out.
const expectDueNow = (at: number | undefined): void => {
    expect(at).toBeGreaterThanOrEqual(T0);
    expect(at).toBeLessThan(T0 + 1_000);
};

// Read off the bare reading, every spent Claude account looked open: a pick from one spent account to another booked the
// held turn for now, and the next pass sent it to be refused within seconds (2026-10-19, grand-alder-29zo, kind-lynx-7jba).
test("without run, a held turn stays held, and its booking moves to the picked account's reopen", async () => {
    const { deps, pressed, moved, sent } = heldOnPick({ "acct-b": FULL_B }, [REFUSED_B]);
    expect(await switchAccount(deps, { conversationId: ID, account: "acct-b" }, T0)).toEqual({ kind: "moved" });
    expect(pressed).toEqual([]);
    // Read by the one reading the resume pass judges the hold with (held-verdict.ts pickedReading), and put on it.
    expect(sent).toContainEqual({ kind: "held-repointed", account: "acct-b", carry: true, reading: { at: sendableAt(REOPEN_B), reopensAt: REOPEN_B } });
    // The card is re-stated in the same write: the picked account's reset; the re-run its `next` derives is the hold's.
    expect(moved).toEqual([["acct-b", { resetsAt: REOPEN_B }]]);
    expect(limitBooking(deps.conversations.state(ID)?.resume.held, "resend")).toEqual({ at: sendableAt(REOPEN_B) });
});

// An account with room has nothing to wait for: the booking is due now (an armed resend goes on the next pass, a
// `wait` answer still waits for a press), and the card states no clock at all.
// Every switch here is a person's pick, so the words it re-points carry it as theirs (accountPicked). Unmarked, they named
// only the account pinned to the conversation, which reads as nothing new: a booking's time re-booked them for the picked
// account's reopen, and a send moved them off it where the records called it spent (2026-12-17, the left-open audit).
test("a pick re-points the waiting words as picked by hand, held turn or none", async () => {
    const picked = { kind: "queue-rerouted", routing: { agent: "claude", harness: "native", account: "acct-b", accountPicked: true } } as const;
    const held = heldOnPick({ "acct-b": FULL_B }, [REFUSED_B]);
    await switchAccount(held.deps, { conversationId: ID, account: "acct-b" }, T0);
    expect(held.sent).toContainEqual(picked);
    const idle = services();
    await ranOnce(idle);
    const send = jest.spyOn(idle.conversations, "send");
    await switchAccount(idle, { conversationId: ID, account: "acct-b" });
    expect(send.mock.calls.map(([, event]) => event)).toContainEqual(picked);
});

test("a pick onto an account with room clears the wait rather than keeping the refused account's", async () => {
    const { deps, moved, sent } = heldOnPick({ "acct-b": claudeReading({ five_hour: { utilization: 40, resetsAt: REOPEN_B } }, T0) });
    await switchAccount(deps, { conversationId: ID, account: "acct-b" }, T0);
    expect(sent).toContainEqual({ kind: "held-repointed", account: "acct-b", carry: true, reading: { at: T0, reopensAt: reopenedBy(T0), openSince: T0 } });
    // No clock on the card, and the re-run booked for now, not the grace after a provider's reset: the next pass sends it.
    expect(moved).toEqual([["acct-b", {}]]);
    expectDueNow(limitBooking(deps.conversations.state(ID)?.resume.held, "resend")?.at);
});

// At the line with no refusal standing is not spent: the pool may hold a sliver, so the booked re-run goes now and the
// provider answers, as it would for any account the records cannot call spent.
test("a pick onto an account only at the line, with no refusal standing, books the held turn for now", async () => {
    const { deps, moved } = heldOnPick({ "acct-b": FULL_B });
    await switchAccount(deps, { conversationId: ID, account: "acct-b" }, T0);
    expect(moved).toEqual([["acct-b", {}]]);
    expectDueNow(limitBooking(deps.conversations.state(ID)?.resume.held, "resend")?.at);
});

// Picking an account is an attempt on it: a seat-marked one is re-tested at once, not on the rationed schedule, so access
// an admin turned back on is found without waiting (claude-seat-check.ts).
test("a pick re-tests the account's seat at once", async () => {
    const asked: [string, { readonly force?: boolean } | undefined][] = [];
    const deps = services({
        claudeSeatCheck: {
            recheck: async (id, options) => {
                asked.push([id, options]);
                return true;
            },
        },
    });
    await ranOnce(deps);
    await switchAccount(deps, { conversationId: ID, account: "acct-a" });
    expect(asked).toEqual([["acct-a", { force: true }]]);
});

// Every path here keeps the held turn's provider, loop and model and swaps the account alone. On 2026-12-17 three
// conversations held on a spent Gemini allowance were moved to a Claude account: each re-ran on Gemini's model through
// Gemini's spent pool with the Claude account's id pinned on it, said "same session, switched account", and was refused
// again until the owner typed a message naming Claude. An account another provider lists is refused before anything is
// re-pointed, re-run or written; moving providers is a turn naming that provider and its model.
const heldOnGemini = () => {
    const pressed: unknown[] = [];
    const sent: unknown[] = [];
    const moved: unknown[] = [];
    const deps = {
        agents: unstubbed<Services["agents"]>("agents", {
            entry: () => conversationEntry({ id: ID, profile: { provider: "gemini", harness: "native" } }),
            clearArchived: async () => undefined,
            switchAccount: async (_id, account) => {
                moved.push(account);
                return undefined;
            },
        }),
        conversations: unstubbed<Services["conversations"]>("conversations", {
            state: () =>
                ({
                    phase: { kind: "idle" },
                    resume: { held: { input: { conversationId: ID, prompt: "go", agent: "gemini", harness: "native", model: "gemini-4-neon-xhigh" }, reason: "limit", ran: true } },
                }) as never,
            send: (_id, event) => {
                sent.push(event);
                return { settled: Promise.resolve(), reply: undefined } as never;
            },
        }),
        turns: unstubbed<Services["turns"]>("turns", {
            resume: async (_id, routing) => {
                pressed.push(routing);
                return { id: "run-2" } as never;
            },
        }),
        claudeSeatCheck: unstubbed<Services["claudeSeatCheck"]>("claudeSeatCheck", { recheck: async () => true }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {}),
        ...verdictOf({}, []),
        // Gemini's one subscription, as the translator lists it; the Claude accounts are acct-a and acct-b (ACCOUNTS).
        // SAFETY: the ownership check reads only each translator account's name.
        cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", { accounts: async () => ({ gemini: [{ name: "antigravity-me.json", label: "me" }] }) as never }),
    };
    return { deps, pressed, sent, moved };
};

test("refuses an account of another provider than the held turn's, pressed or picked, and moves nothing", async () => {
    for (const run of [true, undefined]) {
        const { deps, pressed, sent, moved } = heldOnGemini();
        expect(await switchAccount(deps, { conversationId: ID, account: "acct-b", ...(run === undefined ? {} : { run }) })).toEqual({
            kind: "elsewhere",
            owner: "claude",
            runsOn: "gemini",
        });
        expect([pressed, sent, moved]).toEqual([[], [], []]);
    }
});

test("still moves a held turn onto its own provider's account, and onto an id no provider lists", async () => {
    for (const account of ["antigravity-me.json", "acct-new"]) {
        const { deps, pressed } = heldOnGemini();
        expect(await switchAccount(deps, { conversationId: ID, account, run: true })).toEqual({ kind: "moved", run: "run-2" });
        expect(pressed).toEqual([expect.objectContaining({ agent: "gemini", account })]);
    }
});
