import { fixStance } from "./fix-stance.js";
import type { AgentSummary } from "../schemas/agents.js";

const NO_ATTENTION = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };

const agent = (over: Partial<AgentSummary> = {}): AgentSummary => ({
    id: `ci-fix-web-42`,
    status: `running`,
    provider: `claude`,
    harness: `native`,
    attention: { ...NO_ATTENTION },
    updatedAt: 1_000,
    ...over,
});

const WATCHES = [{ id: `watch-a1b2`, note: `CI on the pushed branch`, intervalSeconds: 60, deadlineAt: 9_000 }];
const DIFF = { files: 2, insertions: 34, deletions: 6 };

// `ongoing` holds the branch's other rows back; `retry` offers the press again.
const WORKING = { kind: `working`, ongoing: true, retry: false };
const NEEDS_YOU = { kind: `needs-you`, ongoing: true, retry: false };
const READY = { kind: `ready` };
const WAITING = { kind: `waiting`, ongoing: true, retry: false };
const ENDED = { kind: `ended`, ongoing: false, retry: true };

test.each([
    [`a live turn`, { status: `running` }, WORKING],
    [`a turn being stopped`, { status: `stopping` }, WORKING],
    // Read off the attention flag, not the status.
    [`a parked turn`, { status: `idle`, attention: { ...NO_ATTENTION, question: true } }, NEEDS_YOU],
    [`a turn parked with no flag yet`, { status: `awaiting` }, NEEDS_YOU],
    [`held work called ready`, { status: `ready` }, READY],
    [`held work left idle`, { status: `idle`, diff: DIFF }, READY],
    [`held work with a message booked beside it`, { status: `ready`, diff: DIFF, next: { kind: `send`, at: 5_000, count: 1 } }, READY],
    // The daemon's reading of a wake to come decides, whatever the watch list says.
    [`an agent the daemon says awaits a wake`, { status: `idle`, awaitingWake: true, diff: DIFF }, WORKING],
    [`a watch the daemon says wakes nobody`, { status: `idle`, awaitingWake: false, watches: WATCHES, diff: DIFF }, READY],
    [`a failure after writing files`, { status: `error`, diff: DIFF }, ENDED],
    [`a finished turn that changed nothing`, { status: `idle` }, ENDED],
    [`a stopped turn`, { status: `stopped` }, ENDED],
    [`a landed fix`, { status: `landed`, diff: DIFF }, { kind: `landed`, ongoing: false, retry: false }],
    // Retrying would spend the same already-refused allowance.
    [`a spent allowance`, { status: `error`, failureCode: `rate_limit` }, WAITING],
    [`a task booked for later`, { status: `idle`, next: { kind: `send`, at: 5_000, count: 1 } }, WAITING],
    // From a newer daemon.
    [`an ending this build does not know`, { status: `teleported` as AgentSummary["status"] }, ENDED],
] satisfies [string, Partial<AgentSummary>, object][])("%s", (_case, over, stance) => {
    expect(fixStance(agent(over))).toMatchObject(stance);
});

test("the hint carries the provider's own sentence, and a turn refused at the door says nothing was started", () => {
    expect(fixStance(agent({ status: `error`, failure: `the model endpoint refused the request` })).hint).toContain(`the model endpoint refused the request`);
    const refused = fixStance(agent({ status: `error`, failureCode: `sandbox-memory-low`, failure: `Sandbox memory is low` }));
    expect(refused).toMatchObject(ENDED);
    expect(refused.hint).toContain(`turned away before it started: Sandbox memory is low.`);
});
