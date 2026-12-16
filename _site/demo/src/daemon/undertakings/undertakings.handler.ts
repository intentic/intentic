import {
    UNDERTAKING_LEASE_DEFAULT_MS,
    UNDERTAKING_LINES_KEPT,
    type Undertaking,
    type UndertakingClaim,
    type UndertakingClaimAnswer,
    type UndertakingHeld,
    type UndertakingReport,
    type Undertakings,
    type UndertakingSettle,
    undertakingWithin,
} from "@intentic/sandbox-contract/schemas/undertakings";
import { refuse } from "@intentic/contract-serve";
import type { Doors } from "../doors";
import { pushRuntime } from "../runtimePush";

// LONG WORK A CLIENT STARTED, as the daemon keeps it (undertakings/undertakings-store.ts), held for this page's life: one
// record per key, claimed at once (a second claim of a running key is refused, or joins it), each report renewing the
// claimant's lease, and settled with an answer or a refusal. A claimant that stops reporting is released as abandoned
// when its lease runs out, and a settled record is forgotten some minutes later. Simplified: one person, so every record
// is the reader's own; no extension token reaches here; and no request names a record (the claim answers no `serves`), so
// a record ends only by its claimant or its lease. Claims, settles, abandonments and reports that say something are
// pushed as the `undertakings` domain.

/** How long a settled or abandoned record is kept, as the daemon keeps it. */
const KEPT_MS = 10 * 60_000;

interface Held {
    readonly record: Omit<Undertaking, `mine`>;
    readonly lease: string;
    readonly leaseMs: number;
}

const held = new Map<string, Held>();
let claims = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

const shown = ({ record }: Held): Undertaking => ({ ...record, mine: true });

// One timer, armed for the soonest lease or keeping that runs out, so a reader hears of an abandonment unasked.
const arm = (): void => {
    clearTimeout(timer);
    const soonest = Math.min(...[...held.values()].map(({ record }) => record.leaseUntil ?? record.keptUntil ?? Infinity));
    // allow(product-polling): one timer for the soonest lease or keeping, armed only while a record has one
    timer = Number.isFinite(soonest) ? setTimeout(sweep, Math.max(0, soonest - Date.now())) : undefined;
};

// Lets go of every claimant whose lease ran out and forgets every record past its keeping, then arms for the next.
function sweep(): void {
    const now = Date.now();
    let abandoned = false;
    for (const [key, entry] of held) {
        const { leaseUntil, ...record } = entry.record;
        if (record.state === `running` && leaseUntil !== undefined && leaseUntil <= now) {
            held.set(key, { ...entry, record: { ...record, state: `abandoned`, updatedAt: now, endedAt: now, keptUntil: now + KEPT_MS } });
            abandoned = true;
        } else if (record.keptUntil !== undefined && record.keptUntil <= now) {
            held.delete(key);
        }
    }
    arm();
    if (abandoned) {
        pushRuntime(`undertakings`);
    }
}

const file = (entry: Held): Held => {
    held.set(entry.record.key, entry);
    arm();
    return entry;
};

const claim = (input: UndertakingClaim): UndertakingClaimAnswer => {
    sweep();
    const going = held.get(input.key);
    if (going?.record.state === `running`) {
        return { claim: input.join === true ? `joined` : `refused`, undertaking: shown(going) };
    }
    const { key, what, leaseMs = UNDERTAKING_LEASE_DEFAULT_MS, join: _join, failed: _failed, ...said } = input;
    const now = Date.now();
    claims += 1;
    const entry = file({
        lease: crypto.randomUUID(),
        leaseMs,
        record: { ...said, key, id: `demo-undertaking-${String(claims)}`, what, state: `running`, lines: [], startedAt: now, updatedAt: now, leaseUntil: now + leaseMs },
    });
    pushRuntime(`undertakings`);
    return { claim: `claimed`, undertaking: shown(entry), lease: entry.lease };
};

// The claimant's own running record under `key`, else the refusal that says why it no longer holds.
const claimed = (key: string, lease: string): Held => {
    sweep();
    const entry = held.get(key) ?? refuse(`nothing is claimed under ${key}`, 404);
    if (entry.record.state !== `running` || entry.lease !== lease) {
        return refuse(`that claim of ${key} no longer holds: it settled, was abandoned, or the key was claimed again`, 409);
    }
    return entry;
};

// A bare renewal moves nothing a reader draws, so only a report that says something is pushed.
const report = ({ key, lease, progress, lines }: UndertakingReport): UndertakingHeld => {
    const entry = claimed(key, lease);
    const now = Date.now();
    const record = { ...entry.record, lines: [...entry.record.lines, ...(lines ?? [])].slice(-UNDERTAKING_LINES_KEPT), updatedAt: now, leaseUntil: now + entry.leaseMs };
    if (progress !== undefined) {
        record.progress = progress;
    }
    const filed = file({ ...entry, record });
    if (progress !== undefined || (lines?.length ?? 0) > 0) {
        pushRuntime(`undertakings`);
    }
    return { undertaking: shown(filed) };
};

const settle = ({ key, lease, outcome }: UndertakingSettle): UndertakingHeld => {
    const entry = claimed(key, lease);
    const now = Date.now();
    const { leaseUntil: _ended, ...running } = entry.record;
    const ended = { ...running, updatedAt: now, endedAt: now, keptUntil: now + KEPT_MS };
    const record: Held[`record`] = outcome.state === `done` ? { ...ended, state: `done` } : { ...ended, state: `failed`, failure: outcome.failure };
    if (outcome.state === `done` && outcome.value !== undefined) {
        record.value = outcome.value;
    }
    const filed = file({ ...entry, record });
    pushRuntime(`undertakings`);
    return { undertaking: shown(filed) };
};

const list = (under: string | undefined): Undertakings => {
    sweep();
    const undertakings = [...held.values()].filter(({ record }) => under === undefined || undertakingWithin(under, record.key)).map(shown);
    return { undertakings: undertakings.toSorted((a, b) => a.startedAt - b.startedAt), now: Date.now() };
};

export const undertakingsDoors = {
    list: ({ under }) => list(under),
    claim,
    report,
    settle,
} satisfies Doors<`undertakings`>;
