import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { effectScope, ref } from "vue";
import { projectScope, setProjectScope } from "../../../app/projectScope";
import { fleetAgent } from "../../../testing/fleetAgent";
import { ownerFilter } from "../../agent-status/ownership";
import type { FleetAgent } from "../useAgents-fleet";

const asking = (id: string, startIn: string, email = `me@example.com`): FleetAgent => fleetAgent(id, { status: `awaiting`, startIn, owner: { email, since: 1 } });
const fleet = ref<readonly FleetAgent[]>([]);
jest.doMock("../useAgents", () => ({ useAgents: () => ({ fleet, heldWakes: ref([]), attention: ref(1) }) }));

const { askForAttention, attentionAsk, attentionOutsideProject, trackScopeInputs } = await import("./attentionOutside");

// A press on the Agents tile with the board already open widens exactly the choices that hide something needing the reader.
it.each<[string, FleetAgent[], number, { project: string | undefined; owner: string | undefined }]>([
    [`keeps choices that hide nothing`, [asking(`a`, `shop`)], 0, { project: `shop`, owner: `me@example.com` }],
    [`clears a project that hides a card`, [asking(`a`, `shop`), asking(`b`, `api`)], 1, { project: undefined, owner: `me@example.com` }],
    [`clears a person's chip that hides a card`, [asking(`a`, `shop`), asking(`b`, `shop`, `ada@example.com`)], 0, { project: `shop`, owner: undefined }],
])(`%s, and takes the reader to the lane`, (_name, cards, outside, left) => {
    localStorage.clear();
    resetSandboxScope();
    effectScope().run(() => trackScopeInputs(ref([]), ref(`me@example.com`)));
    fleet.value = cards;
    setProjectScope(`shop`);
    ownerFilter.value = `me@example.com`;
    expect(attentionOutsideProject.value).toBe(outside);

    askForAttention();

    expect({ project: projectScope.value, owner: ownerFilter.value }).toEqual<{ project: string | undefined; owner: string | undefined }>(left);
    expect(attentionAsk.value).toBe(1);
});
