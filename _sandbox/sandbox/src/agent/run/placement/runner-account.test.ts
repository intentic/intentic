import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import { accountMovedRow } from "@intentic/sandbox-contract/text/notice-rows";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { type LiveRun, RUNS } from "../../../conversations/actor/conversation-holdings.js";
import { conversationAfter } from "../../../conversations/registry/agents-store.testing.js";
import { BACK_ON, memorySeats, scriptedSeatCheck, STILL_OFF } from "../../providers/claude/claude-seat-check.testing.js";
import { harnessServices, turn } from "../turn/turn-plan.testing.js";
import { runnerAccountRoute } from "./runner-account.js";

/* A runner's turn is routed to its account where the accounts are, before it is sent: the runner holds none of them and
   borrows whichever the turn names (2026-09-26, the move off a blocked account reached local turns alone). */

const SEAT_OFF = { at: 0, reason: "Your organization has disabled Claude Code." };
const roomy = { measuredAt: Date.now(), groups: allowanceGroups([{ group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization: 20 }]) };

const fleet = (params: { readonly spare: boolean; readonly provider?: "claude" | "cursor"; readonly probe?: { answer: typeof STILL_OFF } }) => {
    const moves: [string, string][] = [];
    const notes: TranscriptRow[] = [];
    const marks = { seatless: SEAT_OFF };
    const probe = params.probe ?? { answer: STILL_OFF };
    const services = harnessServices({
        agents: unstubbed<Services["agents"]>("agents", {
            entry: () => conversationAfter(3, { profile: { provider: params.provider ?? "claude", harness: "native", account: "seatless" } }),
            switchAccount: async (id: string, account: string) => {
                moves.push([id, account]);
                return undefined;
            },
        }),
        claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", {
            list: async () => [{ id: "seatless", label: "seatless", connectedAt: 0 }, ...(params.spare ? [{ id: "spare", label: "spare", connectedAt: 1 }] : [])],
        }),
        claudeSeats: memorySeats(marks),
        claudeSeatCheck: scriptedSeatCheck({ seats: memorySeats(marks), answer: () => probe.answer }).check,
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", {
            read: async () => (params.spare ? { seatless: { ...roomy, groups: [] }, spare: roomy } : { seatless: { ...roomy, groups: [] } }),
        }),
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({}), flapping: async () => new Set() }),
    });
    const run = unstubbed<LiveRun>("run", { done: false, expired: () => false, note: (row: TranscriptRow) => void notes.push(row) });
    services.conversations.holdings(RUNS).hold("on-runner", "on-runner", run);
    return { services, moves, notes };
};

const onRunner = (overrides: Parameters<typeof turn>[0] = {}) => ({ ...turn({ conversationId: "on-runner", ...overrides }), conversationId: "on-runner" });

test("a turn bound for a runner is sent on a ready account, and the conversation moves with it, said in the chat", async () => {
    const { services, moves, notes } = fleet({ spare: true });

    const routed = await runnerAccountRoute(services, onRunner());

    expect(routed).toMatchObject({ ok: true, input: { account: "spare" } });
    expect(moves).toEqual([["on-runner", "spare"]]);
    expect(notes).toEqual([accountMovedRow({ why: "refused", from: "seatless", to: "spare", said: "Your organization has disabled Claude Code." })]);
});

test("a turn bound for a runner with no other account to take it is held here, before anything is sent", async () => {
    const { services, moves } = fleet({ spare: false });

    const routed = await runnerAccountRoute(services, onRunner());

    expect(routed).toMatchObject({ ok: false, code: "claude-not-entitled", account: "seatless" });
    expect(routed.ok ? "" : routed.message).toContain("Your organization has disabled Claude Code.");
    expect(moves).toEqual([]);
});

test("a turn bound for a runner names the account it is remembered on while that one can serve", async () => {
    const { services, moves } = fleet({ spare: false, probe: { answer: BACK_ON } });

    expect(await runnerAccountRoute(services, onRunner({ account: "seatless" }))).toMatchObject({ ok: true, input: { account: "seatless" } });
    expect(moves).toEqual([]);
});

test("a turn whose loop runs on the runner's own sign-in goes as it came", async () => {
    const { services, moves } = fleet({ spare: true, provider: "cursor" });
    const input = onRunner({ agent: "cursor" });

    expect(await runnerAccountRoute(services, input)).toEqual({ ok: true, input });
    expect(moves).toEqual([]);
});
