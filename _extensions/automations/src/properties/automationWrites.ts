import { sandboxScopeGuard, sandboxValue } from "@intentic/extension-api";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import { AutomationConflictSchema } from "@intentic/sandbox-contract/schemas/automation-revisions";
import { staleRefusal } from "@intentic/sandbox-contract/schemas/revisions";

/** A change to one setting, as the stored automation with that change made. */
export type AutomationChange = (stored: Automation) => Automation;

/** An automation as stored, and the revision it is stored at: undefined from a sandbox that keeps none. */
export interface StoredAutomation {
    readonly automation: Automation;
    readonly revision: string | undefined;
}

/** What writing one change needs from the sandbox, handed in so the ordering can be tested without a daemon. */
export interface AutomationWrites {
    /** The automation as the page's list holds it, at the revision it was listed at; undefined while the list holds none. */
    readonly listed: (id: string) => StoredAutomation | undefined;
    /** The automation as the daemon holds it at this moment, read past every cache; throws, in words, when it can't. */
    readonly read: (id: string) => Promise<StoredAutomation>;
    /**
     * Writes it whole, since the daemon's upsert takes nothing smaller, naming the revision it was made from; answers the
     * revision it is stored at now. Made from a revision since replaced, it is refused with the automation as stored now
     * (automations.contract.ts), and nothing is written.
     */
    readonly write: (automation: Automation, revision: string | undefined) => Promise<string | undefined>;
    /** After a write has landed: whatever draws the list is told, so the page shows it before the setting says saved. */
    readonly written: () => Promise<void>;
}

/**
 * The automation without the rung its job is on (`setup`). The list says which rung that is, but it is the Jobs page's to
 * keep, and a write naming one puts the job there: a copy echoing what the list said then would move it back over a move
 * made on that page since. So every change is made to a copy without it, and only one that chooses a rung names one.
 */
export const withoutRung = (automation: Automation): Automation => {
    const { setup: _rung, ...rest } = automation;
    return rest;
};

/** A change asked for in one sandbox that the person has since left: never written into the next one's manifest. */
export class SandboxSwitched extends Error {}

interface Queued {
    readonly change: AutomationChange;
    readonly writes: AutomationWrites;
    readonly inScope: () => boolean;
    readonly resolve: () => void;
    readonly reject: (error: Error) => void;
}

// One automation's changes in the order they were asked for, and the copy the last write among them left.
interface Lane {
    readonly queue: Queued[];
    known: StoredAutomation | undefined;
}

// ONE WRITE AT A TIME PER AUTOMATION, EACH ON WHAT THE DAEMON HOLDS. The daemon's upsert takes a whole automation and
// offers no field-level patch, so every setting on an automation's page (its instructions autosaving, its rung, its
// schedule, its check...) and its All settings form write the whole record. Made the obvious way, each from the copy the
// page's list holds, two edits a moment apart both started from the same copy and the second put back what the first had
// just written; and anything the daemon had changed that the list had not caught yet (the automation switched off for
// failing, another browser's edit) was written back over too. So a setting hands over its change, not a record: the
// changes for one automation wait here in the order they were asked for, and each is made, when its turn comes, to the
// copy the write before it left, or the list's, and written naming that copy's revision. The daemon refuses a write made
// from a copy it no longer holds and answers with the one it does, which the change is made to once more and written,
// naming that; so nothing that landed meanwhile is written back over, and no read is spent before each write to find out.
// A copy with no revision (a sandbox that keeps none) could be stale with nothing to say so: the change is made to the
// daemon's own copy instead, read straight from it rather than through the cache, as before there were revisions.
// Module state, so a change asked for just before its setting closed (the instructions flush their last sentence on the
// way out) is still written in its turn; scoped to the sandbox, so a switch forgets what was waiting, and a change already
// on its way checks the scope before each step, since the daemon it would reach next is the other sandbox's.
const lanes = sandboxValue(() => new Map<string, Lane>());

// The copy a change is made to: the one the last write in its lane left, else the list's, else the daemon's own.
const copyFor = async (id: string, queued: Queued, lane: Lane): Promise<StoredAutomation> => {
    const known = lane.known ?? queued.writes.listed(id);
    return known?.revision === undefined ? queued.writes.read(id) : known;
};

// The change made to `from` and written naming its revision; refused as made from a copy since replaced, made once more
// to the copy the refusal hands back and written naming that one. Answers the copy the write left.
const writeChange = async (queued: Queued, from: StoredAutomation): Promise<StoredAutomation> => {
    const changed = queued.change(withoutRung(from.automation));
    try {
        return { automation: changed, revision: await queued.writes.write(changed, from.revision) };
    } catch (error) {
        const current = staleRefusal(AutomationConflictSchema).safeParse(error).data?.data.current;
        if (current === undefined) {
            throw error;
        }
        if (!queued.inScope()) {
            throw new SandboxSwitched();
        }
        const { revision, ...automation } = current;
        const again = queued.change(withoutRung(automation));
        return { automation: again, revision: await queued.writes.write(again, revision) };
    }
};

const writeOne = async (id: string, queued: Queued, lane: Lane): Promise<void> => {
    const from = await copyFor(id, queued, lane);
    if (!queued.inScope()) {
        throw new SandboxSwitched();
    }
    lane.known = await writeChange(queued, from);
    await queued.writes.written();
};

// Works through one automation's lane until it is empty, then lets it go; a change that fails settles alone, and the
// next is made to a copy the daemon vouches for, so a refusal never takes the changes behind it down with it.
const drain = async (id: string, lane: Lane, held: Map<string, Lane>): Promise<void> => {
    for (let queued = lane.queue[0]; queued !== undefined; queued = lane.queue[0]) {
        try {
            if (!queued.inScope()) {
                throw new SandboxSwitched();
            }
            await writeOne(id, queued, lane);
            queued.resolve();
        } catch (error) {
            // What the daemon holds after a refusal is not known here: the next change starts from the list's copy.
            lane.known = undefined;
            queued.reject(error instanceof Error ? error : new Error(String(error)));
        }
        lane.queue.shift();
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
            lane.queue.push(queued);
            return;
        }
        const started: Lane = { queue: [queued], known: undefined };
        lanes.value.set(id, started);
        void drain(id, started, lanes.value);
    });

// Whether two values the record holds say the same: lists item by item in order, records field by field, an absent
// field as one holding nothing.
type RecordValue = string | number | boolean | null | undefined | readonly RecordValue[] | RecordFields;
interface RecordFields {
    readonly [field: string]: RecordValue;
}
const isList = (value: RecordValue): value is readonly RecordValue[] => Array.isArray(value);
const isFields = (value: RecordValue): value is RecordFields => typeof value === `object` && value !== null && !Array.isArray(value);
const sameValue = (left: RecordValue, right: RecordValue): boolean => {
    if (Object.is(left, right)) {
        return true;
    }
    if (isList(left) || isList(right)) {
        return isList(left) && isList(right) && left.length === right.length && left.every((item, at) => sameValue(item, right[at]));
    }
    if (!isFields(left) || !isFields(right)) {
        return false;
    }
    return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((field) => sameValue(left[field], right[field]));
};

// SAFETY: an automation is a plain record of plain values (the schema's), which is all RecordValue names.
const fieldsOf = (automation: Automation): RecordFields => automation as RecordFields;

/**
 * What a form that writes the whole automation changed, as a change: each field `built` holds otherwise than `loaded`
 * (the copy the form opened on), made to the automation as it is stored when its turn comes; every other field as stored
 * then. A form open for minutes no longer writes back what changed meanwhile in a field nobody touched in it.
 */
export const formChange =
    (loaded: Automation, built: Automation): AutomationChange =>
    (stored) => {
        const was = fieldsOf(loaded);
        const now = fieldsOf(built);
        const from = fieldsOf(stored);
        const fields = new Set([...Object.keys(from), ...Object.keys(was), ...Object.keys(now)]);
        const merged = Object.fromEntries(
            [...fields].flatMap((field): [string, RecordValue][] => {
                const source = sameValue(now[field], was[field]) ? from : now;
                return field in source ? [[field, source[field]]] : [];
            }),
        );
        // SAFETY: each field taken whole from one of three automations; `id` and `trigger`, which every one holds, among them.
        return merged as Automation;
    };
