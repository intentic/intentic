import { resetSandboxScope } from "@intentic/extension-api";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import { type AutomationWrites, queueAutomationChange, SandboxSwitched } from "./automationWrites";

// Every setting on an automation's page writes the whole record, since that is all the daemon's upsert takes; these hold
// that a change is made, in its turn, to what the daemon holds then, never to a copy someone read before.

const NIGHTLY: Automation = { id: `nightly`, trigger: { kind: `schedule`, cron: `0 3 * * *` }, prompt: `Audit the dependencies.`, enabled: true };

// A daemon holding one automation, whose writes land a tick after they are sent, counting how many are out at once.
const daemon = (initial: Automation = NIGHTLY) => {
    const state = { stored: structuredClone(initial), inFlight: 0, mostInFlight: 0, writes: 0, refusing: false };
    const writes: AutomationWrites = {
        read: async () => structuredClone(state.stored),
        write: async (automation) => {
            state.inFlight += 1;
            state.mostInFlight = Math.max(state.mostInFlight, state.inFlight);
            await Bun.sleep(5);
            state.inFlight -= 1;
            if (state.refusing) {
                state.refusing = false;
                throw new Error(`cron is not valid`);
            }
            state.stored = structuredClone(automation);
            state.writes += 1;
        },
        written: async () => {},
    };
    return { state, writes };
};

test(`two settings changed a moment apart both stay, written one after the other`, async () => {
    const { state, writes } = daemon();
    await Promise.all([
        queueAutomationChange(`nightly`, (stored) => ({ ...stored, prompt: `Audit and open a PR.` }), writes),
        queueAutomationChange(`nightly`, (stored) => ({ ...stored, group: `Chores` }), writes),
    ]);
    expect(state.stored).toEqual({ ...NIGHTLY, prompt: `Audit and open a PR.`, group: `Chores` });
    expect(state.writes).toBe(2);
    expect(state.mostInFlight).toBe(1);
});

test(`what the daemon changed meanwhile is kept, not written back from the page's copy`, async () => {
    const { state, writes } = daemon();
    // Switched off for failing after the page last read the list.
    state.stored = { ...NIGHTLY, enabled: false, quarantined: { at: 2, failures: 3 } };
    await queueAutomationChange(`nightly`, (stored) => ({ ...stored, actsAs: `no-accounts` }), writes);
    expect(state.stored).toEqual({ ...NIGHTLY, enabled: false, quarantined: { at: 2, failures: 3 }, actsAs: `no-accounts` });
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
