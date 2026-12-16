import { sandboxScopeGuard, sandboxValue } from "@intentic/extension-api";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";

/** A change to one setting, as the stored automation with that change made. */
export type AutomationChange = (stored: Automation) => Automation;

/** What writing one change needs from the sandbox, handed in so the ordering can be tested without a daemon. */
export interface AutomationWrites {
    /** The automation as the daemon holds it at this moment, read past every cache; throws, in words, when it can't. */
    readonly read: (id: string) => Promise<Automation>;
    /** Writes it whole: the daemon's upsert takes nothing smaller. */
    readonly write: (automation: Automation) => Promise<void>;
    /** After a write has landed: whatever draws the list is told, so the page shows it before the setting says saved. */
    readonly written: () => Promise<void>;
}

/** A change asked for in one sandbox that the person has since left: never written into the next one's manifest. */
export class SandboxSwitched extends Error {}

interface Queued {
    readonly change: AutomationChange;
    readonly writes: AutomationWrites;
    readonly inScope: () => boolean;
    readonly resolve: () => void;
    readonly reject: (error: Error) => void;
}

// ONE WRITE AT A TIME PER AUTOMATION, EACH ON WHAT THE DAEMON HOLDS. The daemon's upsert takes a whole automation and
// offers neither a field-level patch nor a revision to check, so every setting on an automation's page (its instructions
// autosaving, its model, its schedule, its check...) writes the whole record. Made the obvious way, each from the copy the
// page's list holds, two edits a moment apart both started from the same copy and the second put back what the first had
// just written; and anything the daemon had changed that the list had not caught yet (the automation switched off for
// failing, another browser's edit) was written back over too. So a setting hands over its change, not a record: the
// changes for one automation wait here in the order they were asked for, and each is made, when its turn comes, to the
// automation as the daemon answers it at that moment, read straight from the daemon rather than through the cache (whose
// read could have left before the previous write landed). That leaves only the instant between that read and the write
// for anything else to slip into, which nothing short of a revision in the contract would close.
// Module state, so a change asked for just before its setting closed (the instructions flush their last sentence on the
// way out) is still written in its turn; scoped to the sandbox, so a switch forgets what was waiting, and a change already
// on its way checks the scope before each step, since the daemon it would reach next is the other sandbox's.
const lanes = sandboxValue(() => new Map<string, Queued[]>());

const writeOne = async (id: string, queued: Queued): Promise<void> => {
    const stored = await queued.writes.read(id);
    if (!queued.inScope()) {
        throw new SandboxSwitched();
    }
    await queued.writes.write(queued.change(stored));
    await queued.writes.written();
};

// Works through one automation's lane until it is empty, then lets it go; a change that fails settles alone, and the
// next is still made to the daemon's own copy, so a refusal never takes the changes behind it down with it.
const drain = async (id: string, lane: Queued[], held: Map<string, Queued[]>): Promise<void> => {
    for (let queued = lane[0]; queued !== undefined; queued = lane[0]) {
        try {
            if (!queued.inScope()) {
                throw new SandboxSwitched();
            }
            await writeOne(id, queued);
            queued.resolve();
        } catch (error) {
            queued.reject(error instanceof Error ? error : new Error(String(error)));
        }
        lane.shift();
    }
    if (held.get(id) === lane) {
        held.delete(id);
    }
};

/** Makes one change to a saved automation, after every change asked for before it; settles once it is written or refused. */
export const queueAutomationChange = (id: string, change: AutomationChange, writes: AutomationWrites): Promise<void> =>
    new Promise<void>((resolve, reject) => {
        const queued: Queued = { change, writes, inScope: sandboxScopeGuard(), resolve, reject };
        const lane = lanes.value.get(id);
        if (lane !== undefined) {
            lane.push(queued);
            return;
        }
        const started = [queued];
        lanes.value.set(id, started);
        void drain(id, started, lanes.value);
    });
