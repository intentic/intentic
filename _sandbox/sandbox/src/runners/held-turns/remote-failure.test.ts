import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { lentToRunner } from "../ownership/account-holds.js";
import { remoteFailuresHere, unbooked } from "./remote-failure.js";

/* A runner's failed turn is carried on by the parent, never relayed as a promise the parent does not keep (2026-11-11). */

const turn = { conversationId: "c1", prompt: "fix the grapple", agent: "claude" as const, harness: "native" as const };

async function* frames(...events: AgentEvent[]): AsyncGenerator<AgentEvent> {
    yield* events;
}

const relayed = async (events: AgentEvent[], input: typeof turn & { resume?: "auth" } = turn) => {
    const sent: unknown[] = [];
    const out: AgentEvent[] = [];
    // The runs ended on the runner, as `runner/conversation`.
    const interrupted: string[] = [];
    // The seats marked refused here, as `account: reason`.
    const seats: string[] = [];
    const deps = {
        conversations: { send: (_id: string, event: unknown) => sent.push(event) },
        logger: { info: () => undefined, warn: () => undefined },
        claudeSeats: {
            refuse: async (account: string, reason: string) => {
                seats.push(`${account}: ${reason}`);
            },
        },
        runnerHub: {
            client: (runner: string) => ({
                interrupt: async ({ conversationId }: { conversationId: string }) => {
                    interrupted.push(`${runner}/${conversationId}`);
                },
            }),
        },
    };
    // SAFETY: the relay only calls `send`, `logger.info` and a runner's `interrupt`, all stubbed here; the actor's reply
    // and the interrupt's answer are never read.
    for await (const frame of remoteFailuresHere(deps as never, input, "omen", frames(...events))) {
        out.push(frame);
    }
    return { sent, out, interrupted, seats };
};

const refused: AgentEvent = {
    kind: "error",
    code: "claude-token-refused",
    account: "acct-1",
    message: "Failed to authenticate: OAuth token revoked.",
    autoResume: "scheduled",
};

test("a borrowed Claude token refused on the runner is held here for a re-mint, superseding the token lent there", async () => {
    lentToRunner("omen", "acct-1", "token-lent");
    const { sent, out } = await relayed([{ kind: "session", sessionId: "s1" }, { kind: "delta", text: "working" }, refused, { kind: "done" }]);
    expect(sent).toEqual([
        {
            kind: "turn-held",
            held: { input: turn, reason: "auth", ran: true, sessionId: "s1", remint: { account: "acct-1", refusedToken: "token-lent" } },
        },
    ]);
    expect(out.find((frame) => frame.kind === "error")).toMatchObject({ autoResume: "scheduled" });
});

// 2026-12-08 (sub-noodle-tkpu): the refused run stayed up on the runner for fifteen silent minutes, and the re-run
// waits for it to be over.
test("the run a held refusal came from is ended on the runner, and a refusal held for nothing ends nothing", async () => {
    expect((await relayed([{ kind: "delta", text: "working" }, refused])).interrupted).toEqual(["omen/c1"]);
    expect((await relayed([refused], { ...turn, resume: "auth" })).interrupted).toEqual([]);
    expect((await relayed([{ kind: "error", message: "The CLI died.", autoResume: "scheduled" }])).interrupted).toEqual([]);
});

test("the re-mint's own re-run refused before it ran is not held again, and promises nothing", async () => {
    const { sent, out } = await relayed([refused], { ...turn, resume: "auth" });
    expect(sent).toEqual([]);
    expect(out[0]).toMatchObject({ autoResume: "available" });
});

test("the re-mint's own re-run refused after it ran met a later rotation, so it is held for another re-mint", async () => {
    lentToRunner("omen", "acct-1", "token-reminted");
    const { sent, out } = await relayed([{ kind: "delta", text: "hours of work" }, refused], { ...turn, resume: "auth" });
    expect(sent).toEqual([
        {
            kind: "turn-held",
            held: { input: { ...turn, resume: "auth" }, reason: "auth", ran: true, remint: { account: "acct-1", refusedToken: "token-reminted" } },
        },
    ]);
    expect(out.find((frame) => frame.kind === "error")).toMatchObject({ autoResume: "scheduled" });
});

test("a re-run the runner booked for itself is offered for a press here, never read as one coming", async () => {
    const stopped: AgentEvent = { kind: "error", message: "The CLI died.", autoResume: "scheduled", nextAt: 123 };
    const { sent, out } = await relayed([stopped]);
    expect(sent).toEqual([]);
    expect(out[0]).toEqual({ kind: "error", message: "The CLI died.", autoResume: "available" });
});

test("a frame that promised nothing passes through untouched", () => {
    const frame = { kind: "error" as const, message: "nope" };
    expect(unbooked(frame)).toBe(frame);
});

// The runner files a seat refusal in its own records, about an account it does not hold; this sandbox routes the
// conversation's next turn off a switched-off account only once it knows (agent/run/placement/runner-account.ts).
test("a lent Claude account the runner found switched off is marked here, and the runner's own accounts are not", async () => {
    lentToRunner("omen", "acct-seat", "token-lent");
    const switchedOff = (account: string): AgentEvent => ({
        kind: "error",
        code: "claude-not-entitled",
        account,
        message: "Your organization has disabled Claude Code.",
    });
    expect((await relayed([switchedOff("acct-seat"), { kind: "done" }])).seats).toEqual(["acct-seat: Your organization has disabled Claude Code."]);
    expect((await relayed([switchedOff("runner-own"), { kind: "done" }])).seats).toEqual([]);
    expect((await relayed([{ ...refused, account: "acct-seat" }])).seats).toEqual([]);
});
