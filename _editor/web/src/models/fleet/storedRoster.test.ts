// The board's early paint: the roster the stream last sent, stored per sandbox and read back at the next start. Never
// across a build, never a broken record.
import "@intentic/testing/dom";
import { AgentSummarySchema } from "@intentic/sandbox-contract/schemas/agents";
import { NO_ATTENTION } from "../agent-status/agentStatus-lanes";
import { readStoredRoster, writeStoredRoster } from "./storedRoster";

const agent = AgentSummarySchema.parse({ id: `a1`, status: `running`, provider: `claude`, harness: `native`, updatedAt: 0, attention: NO_ATTENTION });

afterEach(() => localStorage.clear());

// A sandbox remembered with no sessions is known to have none (the board draws its empty lanes at once), while one never
// stored is not known at all (the board waits for its stream).
it(`reads back what this build stored for the sandbox, an empty roster included`, () => {
    writeStoredRoster(`sb1`, `b1`, [agent]);
    writeStoredRoster(`sb2`, `b1`, []);
    expect([`sb1`, `sb2`, `sb3`, undefined].map((id) => readStoredRoster(id, `b1`))).toEqual([[agent], [], undefined, undefined]);
});

it.each([
    [`another build`, JSON.stringify({ build: `b0`, agents: [agent] })],
    [`a broken record`, `{not json`],
    // The array alone was checked once, so a list of anything was handed to the board and broke the first card drawn.
    [`a record whose agents are not agents`, JSON.stringify({ build: `b1`, agents: [{ id: 7 }, `a2`] })],
])(`reads nothing from %s`, (_case, stored) => {
    localStorage.setItem(`intentic.roster.sb1`, stored);
    expect(readStoredRoster(`sb1`, `b1`)).toBeUndefined();
});
