import { resetSandboxScope } from "@intentic/extension-api";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import { type AutomationWrites, formChange, queueAutomationChange, SandboxSwitched } from "./automationWrites";

// Every setting on an automation's page writes the whole record, since that is all the daemon's upsert takes; these hold
// that a change is made, in its turn, to what the daemon holds then, never to a copy someone read before: each write
// names the revision of the copy it was made from, and one made from a copy since replaced is made again to the one the
// daemon answers with.

const NIGHTLY: Automation = { id: `nightly`, trigger: { kind: `schedule`, cron: `0 3 * * *` }, prompt: `Audit the dependencies.`, enabled: true };

// The daemon's refusal of a write made from a replaced copy, as the host's client reads it: its status, and the copy it holds.
class Refusal extends Error {
    constructor(
        readonly status: number,
        readonly data: object,
    ) {
        super(`this automation changed since it was read`);
    }
}

// What the fake daemon holds and has been asked: `listed` is a page list that fell behind it, at revision r0.
interface DaemonState {
    stored: Automation;
    at: number;
    listed: Automation | undefined;
    inFlight: number;
    mostInFlight: number;
    writes: number;
    reads: number;
    refusing: boolean;
    readonly named: (string | undefined)[];
}

// A daemon holding one automation at a revision that moves with every write, whose writes land a tick after they are
// sent, counting how many are out at once. `revisions: false` is a sandbox that keeps none.
const daemon = (initial: Automation = NIGHTLY, { revisions = true } = {}) => {
    const state: DaemonState = { stored: structuredClone(initial), at: 1, listed: undefined, inFlight: 0, mostInFlight: 0, writes: 0, reads: 0, refusing: false, named: [] };
    const revision = (): string | undefined => (revisions ? `r${state.at}` : undefined);
    const writes: AutomationWrites = {
        // The page's list: what it last read, which is the daemon's copy unless a test says it fell behind.
        listed: () => ({ automation: structuredClone(state.listed ?? state.stored), revision: state.listed === undefined || !revisions ? revision() : `r0` }),
        read: async () => {
            state.reads += 1;
            return { automation: structuredClone(state.stored), revision: revision() };
        },
        write: async (automation, named) => {
            state.named.push(named);
            state.inFlight += 1;
            state.mostInFlight = Math.max(state.mostInFlight, state.inFlight);
            // On the wire: any other write sent meanwhile would be seen in flight beside it.
            await new Promise((landed) => setImmediate(landed));
            state.inFlight -= 1;
            if (named !== undefined && named !== revision()) {
                throw new Refusal(409, { reason: `stale`, current: { ...state.stored, revision: revision() } });
            }
            if (state.refusing) {
                state.refusing = false;
                throw new Error(`cron is not valid`);
            }
            state.stored = structuredClone(automation);
            state.at += 1;
            state.writes += 1;
            return revision();
        },
        written: async () => {},
    };
    return { state, writes };
};

test(`two settings changed a moment apart both stay, written one after the other with no read between`, async () => {
    const { state, writes } = daemon();
    await Promise.all([
        queueAutomationChange(`nightly`, (stored) => ({ ...stored, prompt: `Audit and open a PR.` }), writes),
        queueAutomationChange(`nightly`, (stored) => ({ ...stored, group: `Chores` }), writes),
    ]);
    expect(state.stored).toEqual({ ...NIGHTLY, prompt: `Audit and open a PR.`, group: `Chores` });
    expect(state.writes).toBe(2);
    expect(state.mostInFlight).toBe(1);
    // The second names the revision the first left; neither asked the daemon first.
    expect(state.named).toEqual([`r1`, `r2`]);
    expect(state.reads).toBe(0);
});

test(`what the daemon changed meanwhile is kept, not written back from the page's copy`, async () => {
    const { state, writes } = daemon();
    // Switched off for failing after the page last read the list.
    state.listed = NIGHTLY;
    state.stored = { ...NIGHTLY, enabled: false, quarantined: { at: 2, failures: 3 } };
    await queueAutomationChange(`nightly`, (stored) => ({ ...stored, actsAs: `no-accounts` }), writes);
    expect(state.stored).toEqual({ ...NIGHTLY, enabled: false, quarantined: { at: 2, failures: 3 }, actsAs: `no-accounts` });
    expect(state.named).toEqual([`r0`, `r1`]);
    expect(state.writes).toBe(1);
});

// Made again once: a copy that moves again under the second write is that change's refusal, said on its setting.
test(`a change refused as stale twice is refused`, async () => {
    const { state, writes } = daemon();
    state.listed = NIGHTLY;
    const write = writes.write;
    let calls = 0;
    const racing: AutomationWrites = {
        ...writes,
        write: async (automation, named) => {
            calls += 1;
            if (calls === 2) {
                state.at += 1;
            }
            return write(automation, named);
        },
    };
    await expect(queueAutomationChange(`nightly`, (stored) => ({ ...stored, group: `Chores` }), racing)).rejects.toMatchObject({ status: 409 });
    expect(state.stored).toEqual(NIGHTLY);
});

test(`a refused change fails alone, and the one behind it is still made to the daemon's copy`, async () => {
    const { state, writes } = daemon();
    state.refusing = true;
    const refused = queueAutomationChange(`nightly`, (stored) => ({ ...stored, trigger: { kind: `schedule`, cron: `nope` } }), writes);
    const kept = queueAutomationChange(`nightly`, (stored) => ({ ...stored, group: `Chores` }), writes);
    await expect(refused).rejects.toThrow(`cron is not valid`);
    await kept;
    expect(state.stored).toEqual({ ...NIGHTLY, group: `Chores` });
});

test(`a change still waiting when the sandbox is switched is never written`, async () => {
    const { state, writes } = daemon();
    // Settled together: bun's `rejects` drives a pending promise to its end, which would leave the second unheard.
    const settled = Promise.allSettled([
        queueAutomationChange(`nightly`, (stored) => ({ ...stored, prompt: `First.` }), writes),
        queueAutomationChange(`nightly`, (stored) => ({ ...stored, prompt: `Second.` }), writes),
    ]);
    resetSandboxScope();
    const outcomes = await settled;
    expect(outcomes.map((outcome) => outcome.status === `rejected` && outcome.reason instanceof SandboxSwitched)).toEqual([true, true]);
    expect(state.stored).toEqual(NIGHTLY);
    expect(state.writes).toBe(0);
});

// A sandbox that keeps no revisions lists none and answers none: each change is made to the daemon's own copy, read just
// before it is written, and the write names nothing, as before there were revisions.
test(`with no revision to name, each change is made to the daemon's copy read just before it`, async () => {
    const { state, writes } = daemon(NIGHTLY, { revisions: false });
    state.listed = NIGHTLY;
    state.stored = { ...NIGHTLY, enabled: false };
    await Promise.all([
        queueAutomationChange(`nightly`, (stored) => ({ ...stored, prompt: `Audit and open a PR.` }), writes),
        queueAutomationChange(`nightly`, (stored) => ({ ...stored, group: `Chores` }), writes),
    ]);
    expect(state.stored).toEqual({ ...NIGHTLY, enabled: false, prompt: `Audit and open a PR.`, group: `Chores` });
    expect(state.reads).toBe(2);
    expect(state.named).toEqual([undefined, undefined]);
});

// The All settings form writes the whole automation: its save is what it changed from the copy it opened on, made to the
// automation as stored when its turn comes, so a setting changed elsewhere while it was open stays.
test(`a whole-record form changes only what it changed from the copy it opened on`, async () => {
    const { state, writes } = daemon();
    const loaded = { ...NIGHTLY, group: `Chores` };
    state.stored = { ...loaded, models: [{ provider: `anthropic`, model: `opus` }], enabled: false };
    const built: Automation = { ...loaded, prompt: `Audit and open a PR.`, note: `weekly` };
    delete built.group;

    await queueAutomationChange(`nightly`, formChange(loaded, built), writes);
    expect(state.stored).toEqual({ ...NIGHTLY, prompt: `Audit and open a PR.`, note: `weekly`, models: [{ provider: `anthropic`, model: `opus` }], enabled: false });
});

// The list says which rung of the model ladder an automation's job is on, but that is the Jobs page's to keep, and a write
// naming a rung moves the job there: the rung the list said, written back, would undo a move made on that page since.
test(`a change names a rung only when it chose one, never the one its copy said`, async () => {
    const { state, writes } = daemon();
    state.stored = { ...NIGHTLY, setup: `high` };
    await queueAutomationChange(`nightly`, (stored) => ({ ...stored, group: `Chores` }), writes);
    expect(state.stored).toEqual({ ...NIGHTLY, group: `Chores` });

    await queueAutomationChange(`nightly`, (stored) => ({ ...stored, setup: `low` }), writes);
    expect(state.stored.setup).toBe(`low`);
    // The next change is made to the copy that write left, less the rung it named.
    await queueAutomationChange(`nightly`, (stored) => ({ ...stored, note: `weekly` }), writes);
    expect(state.stored).toEqual({ ...NIGHTLY, group: `Chores`, note: `weekly` });

    // Refused as made from a replaced copy, it is made again to the daemon's, less the rung that one says too.
    state.listed = { ...NIGHTLY, setup: `high` };
    state.stored = { ...NIGHTLY, setup: `medium` };
    await queueAutomationChange(`nightly`, (stored) => ({ ...stored, prompt: `Audit and open a PR.` }), writes);
    expect(state.stored).toEqual({ ...NIGHTLY, prompt: `Audit and open a PR.` });
});
