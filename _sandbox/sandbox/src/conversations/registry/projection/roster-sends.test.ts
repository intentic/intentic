import { waitFor } from "@intentic/testing/bun";
import { NO_ATTENTION } from "@intentic/sandbox-contract/models/agent-lanes";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { placedRoster } from "./board-places.js";
import { rosterSends, type RosterSource } from "./roster-sends.js";

// The registry's projection as a send reads it, counting what each send cost: a whole roster, or the cards asked for.
const counted = (): RosterSource & { readonly built: () => number; readonly asked: () => string[][] } => {
    let built = 0;
    const asked: string[][] = [];
    const card = (id: string): AgentSummary => ({ id, status: "running", attention: NO_ATTENTION, provider: "claude", harness: "native", updatedAt: 1 });
    return {
        list: () => {
            built += 1;
            return placedRoster([card("c1"), card("c2")]);
        },
        cardsOf: (ids) => {
            asked.push([...ids]);
            return ids.map(card);
        },
        built: () => built,
        asked: () => asked,
    };
};

const ids = (agents: AgentSummary[]): string[] => agents.map((agent) => agent.id);

describe("roster sends", () => {
    it("builds no whole roster for progress when every listener asked for changes, and one shared answer per send", () => {
        const source = counted();
        const sends = rosterSends(source, 0);
        const heard: { readonly ids: string[]; readonly rev: number; readonly whole: boolean }[][] = [[], []];
        for (const into of heard) {
            sends.subscribe((agents, rev, whole) => into.push({ ids: ids(agents), rev, whole }), "changes");
        }
        expect(source.built()).toBe(2);

        sends.progress("c2");
        expect(heard.map((sent) => sent.at(-1))).toEqual([
            { ids: ["c2"], rev: 1, whole: false },
            { ids: ["c2"], rev: 1, whole: false },
        ]);
        expect(source.built()).toBe(2);
        expect(source.asked()).toEqual([["c2"]]);

        // A change someone made is whole to everyone, built once for all of them.
        sends.broadcast();
        expect(heard.map((sent) => sent.at(-1))).toEqual([
            { ids: ["c1", "c2"], rev: 2, whole: true },
            { ids: ["c1", "c2"], rev: 2, whole: true },
        ]);
        expect(source.built()).toBe(3);
    });

    it("names each moved card once per send however often it moved, and only since the send before", async () => {
        const source = counted();
        const sends = rosterSends(source, 40);
        const changes: string[][] = [];
        const unsubscribe = sends.subscribe((agents, _rev, whole) => (whole ? undefined : changes.push(ids(agents))), "changes");

        sends.progress("c1");
        sends.progress("c2");
        sends.progress("c2");
        sends.progress("c1");
        // The first after a quiet spell goes at once; the rest of the burst waits for the window.
        expect(changes).toEqual([["c1"]]);
        await waitFor(() => expect(changes).toEqual([["c1"], ["c2", "c1"]]));
        expect(sends.revision()).toBe(4);
        unsubscribe();
    });

    // What a move changed on the board is told against the cards the listeners hold, so none may start out ahead of the others.
    it("sends what was waiting before a new listener starts", () => {
        const sends = rosterSends(counted(), 60_000);
        const first: { readonly ids: string[]; readonly whole: boolean }[] = [];
        sends.subscribe((agents, _rev, whole) => first.push({ ids: ids(agents), whole }), "changes");
        sends.progress("c1");
        sends.progress("c2");
        expect(first).toHaveLength(2);
        sends.subscribe(() => {}, "changes");
        expect(first.at(-1)).toEqual({ ids: ["c2"], whole: false });
        expect(sends.placeOf("c2")).toEqual({ board: { lane: "active", why: "none" } });
    });
});
