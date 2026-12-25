import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../../composition.js";
import type { AdmitRequest } from "../../../../workload/resource-budget.js";
import { heldFleet } from "./held-fleet.testing.js";
import type { HeldTurn } from "./held-turn.js";
import { ROOM_SETTLE_MS } from "./room-holds.js";

// Two actions the owner approved were turned away for memory (2026-12-25) and never sent, with room free for most of an
// hour: turns nobody watches. Kept now, they go by themselves, and only into room for a turn of theirs: the door asks
// more of one than of a person's, so one let go on room for a person's is turned away again ten minutes later.

const NOW = 1_800_000_000_000;
const LOW = { kind: "error", code: "sandbox-memory-low", message: "Sandbox memory is low." } as const;
const turnedAway = (conversationId: string, unattended?: true): HeldTurn => ({
    reason: "door",
    ran: false,
    run: `run-${conversationId}`,
    input: { prompt: `carry out ${conversationId}`, conversationId, isolated: true, agent: "claude", harness: "native", unattended },
});

// Memory free for a person's turn since long before `NOW`; `roomy` names whose unattended turn there is room for as well.
const fleetWith = async (roomy: Set<string>) => {
    const asked: AdmitRequest[] = [];
    const resources = unstubbed<Services["resources"]>("resources", {
        roomSince: async () => NOW - ROOM_SETTLE_MS,
        admit: async (request) => {
            asked.push(request);
            return roomy.has(request.owner ?? "")
                ? { verdict: "run", waitedMs: 0 }
                : unstubbed<Extract<Awaited<ReturnType<Services["resources"]["admit"]>>, { verdict: "refuse" }>>("refusal", { verdict: "refuse" });
        },
    });
    return { asked, ...(await heldFleet({ over: { resources } })) };
};

test("a kept turn nobody watches goes once there is room for one, its admission kept for the door", async () => {
    const roomy = new Set<string>();
    const fleet = await fleetWith(roomy);
    await fleet.strand(turnedAway("approved", true), NOW - 60_000, LOW);

    await fleet.tick(NOW);
    expect(fleet.started).toEqual([]);
    expect(fleet.held("approved")).toMatchObject({ reason: "door", fired: false });

    roomy.add("approved");
    await fleet.tick(NOW + 5_000);
    expect(fleet.started.map((turn) => [turn.conversationId, turn.unattended, turn.pressed])).toEqual([["approved", true, undefined]]);
    expect(fleet.asked.at(-1)).toEqual({ workload: "agentRuntime", attended: false, owner: "approved", forTurn: true });
});

test("one with no room yet does not keep back a turn behind it that has", async () => {
    const fleet = await fleetWith(new Set());
    await fleet.strand(turnedAway("approved", true), NOW - 120_000, LOW);
    await fleet.strand(turnedAway("pressed"), NOW - 60_000, LOW);

    await fleet.tick(NOW);
    // A turn somebody waits on needs only the room there is, which the settled reading already said.
    expect(fleet.started.map((turn) => turn.conversationId)).toEqual(["pressed"]);
    expect(fleet.asked.map((request) => request.owner)).toEqual(["approved"]);
    expect(fleet.held("approved")).toMatchObject({ fired: false });
});
