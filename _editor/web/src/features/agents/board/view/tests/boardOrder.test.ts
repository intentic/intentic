import { placesOf } from "@intentic/sandbox-contract/models/board/places";
import { AgentSummarySchema } from "@intentic/sandbox-contract/schemas/agents";
import { ref } from "vue";
import { foldChildren } from "../../../../../models/fleet/board/childFold";
import { type FleetAgent, laneGroups } from "../../../../../models/fleet/useAgents-fleet";
import golden from "../../../../../../../../_shared/sandbox-contract/golden/board-order.json";
import { draftsUnderAttention, useLaneGroups } from "../laneGroups";

// THE BOARD'S ORDER IS WRITTEN TWICE, here and in the Android app's core (_editor/mobile-core `client/board`), which draws its
// board before any page of this one is up. One file holds a sandbox's agents and the order they read in, and each side is
// held to it: a rule changed here alone fails here, and one changed in the file fails there.

const { agents, order, hosts } = golden;

const board = () => {
    const fleet = agents.map((agent): FleetAgent => ({ ...AgentSummarySchema.parse(agent), open: false, unread: false, unsent: false }));
    const folded = foldChildren(laneGroups(fleet.toSorted((a, b) => b.updatedAt - a.updatedAt)));
    const lanes = draftsUnderAttention(folded.lanes, folded.families);
    const { groupsFor } = useLaneGroups({
        cardsFor: (lane) => lanes[lane],
        filtering: ref(false),
        selected: ref(undefined),
        folds: ref(new Set()),
        trayFor: () => undefined,
        scope: { boardFamilies: ref(folded.families) },
    });
    const drawn = (lane: `attention` | `active` | `finished`) => Object.fromEntries(groupsFor(lane).map(({ key, cards }) => [key === `lane` ? lane : key, cards.map(({ id }) => id)]));
    return { order: { ...drawn(`attention`), ...drawn(`active`), ...drawn(`finished`) }, hosts: Object.fromEntries([...folded.hosts].map(([id, { id: host }]) => [id, host])) };
};

describe(`the board's order, as the app's core draws it too`, () => {
    it(`stands in the file as this board draws it`, () => {
        expect(board()).toEqual({ order, hosts });
    });

    it(`is read off where the sandbox itself says each card belongs`, () => {
        const places = placesOf(agents.map((agent) => ({ ...AgentSummarySchema.parse(agent), board: undefined })));
        expect(Object.fromEntries(agents.map(({ id, board: place }) => [id, place]))).toEqual(JSON.parse(JSON.stringify(Object.fromEntries(places))));
    });
});
