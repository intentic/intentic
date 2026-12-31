import "@intentic/testing/dom";
import { ref } from "vue";
import { findingsStanding } from "./asksStanding";

// What the Agents tile's hover says of its count: why it is lower than the number the findings' card shows.

const attention = ref(0);
jest.doMock("../useAgents", () => ({ useAgents: () => ({ fleet: ref([]), heldWakes: ref([]), attention }) }));
const { agentsBadge } = await import("./agentsTile");

it.each<[number, number, string | undefined]>([
    [0, 0, undefined],
    [2, 0, `2 need you`],
    // One finding is one on both.
    [1, 1, `1 needs you`],
    [1, 3, `1 needs you, counting 3 findings in the Inbox as one`],
    [4, 3, `4 need you, counting 3 findings in the Inbox as one`],
])(`says a count of %i with %i findings as "%s"`, (count, found, said) => {
    attention.value = count;
    findingsStanding.value = found;
    expect(agentsBadge.value?.tooltip).toBe(said);
});
