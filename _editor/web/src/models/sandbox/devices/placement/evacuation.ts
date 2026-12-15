import type { SandboxEvacuateLine, SandboxEvacuatePlan } from "@intentic/sandbox-contract/schemas/device-move";
import { formatBinaryBytes } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { blockerWords, type FoldedComputer, type MoveTarget, type MoveVerdict, type Placement, type PlacementColumn } from "./devicePlacement";

// EVERY SANDBOX OFF ONE COMPUTER (2026-12-15): before an OS reinstall, a disk swap, retiring it. The board's "Move all
// to…" weighs each other computer by the one thing the daemon refuses the whole move for, the room on its disk for what
// the sandboxes hold together with a tenth kept free (the daemon's evacuate.ts `fitsIn`); each sandbox's own gate still
// says its own refusal in the plan (`sandboxMoves.evacuatePlan`). Then the run folded from its stream. Pure (evacuation.test.ts).

/** The share of the target's free room kept free beside what arrives: an engine run to its last byte stops working. */
const KEEP_FREE = 0.1;

/** Whether `total` bytes fit in `free`, a tenth kept; unknown room is not a refusal. */
export const fitsIn = (total: number, free: number | undefined): boolean => free === undefined || total <= free * (1 - KEEP_FREE);

/** What a column's sandboxes hold together, the ones that said; undefined when none did. */
const evacuationBytes = (column: PlacementColumn): number | undefined => {
    const said = column.sandboxes.map((sandbox) => sandbox.diskBytes).filter((bytes): bytes is number => bytes !== undefined);
    return said.length === 0 ? undefined : said.reduce((sum, bytes) => sum + bytes, 0);
};

const freeOf = (column: PlacementColumn): number | undefined => (column.disk === undefined ? undefined : column.disk.totalBytes - column.disk.usedBytes);

const verdict = (kind: MoveVerdict[`kind`], words: string, why: MoveVerdict[`why`]): MoveVerdict => ({
    kind,
    tone: kind === `fits` ? `success` : kind === `cannot` ? `danger` : kind === `same` ? `neutral` : `warning`,
    why,
    words,
    base: false,
    movable: false,
});

/** Whether `to` has the room for everything on `from`, in the words a picker row says it. */
const evacuationVerdict = (from: PlacementColumn, to: PlacementColumn | FoldedComputer): MoveVerdict => {
    if (`blocker` in to) {
        return verdict(`cannot`, t(`sandbox.placement.verdict.cannot`, { why: blockerWords(to.blocker) }), { kind: `blocked`, blocker: to.blocker });
    }
    const need = evacuationBytes(from);
    const free = freeOf(to);
    if (need === undefined || free === undefined) {
        return verdict(`tight`, t(`sandbox.placement.verdict.unreported`, { what: t(`sandbox.placement.fact.disk`) }), { kind: `unreported`, what: [`disk`] });
    }
    if (!fitsIn(need, free)) {
        const short = need - free * (1 - KEEP_FREE);
        return verdict(`cannot`, t(`sandbox.placement.verdict.cannot`, { why: t(`sandbox.placement.verdict.diskShort`, { size: formatBinaryBytes(short) }) }), {
            kind: `disk-short`,
            bytes: short,
        });
    }
    return verdict(`fits`, t(`sandbox.placement.evacuate.fitsFree`, { free: formatBinaryBytes(free) }), undefined);
};

/** Every other computer for "Move all to…", the ones that take sandboxes first, then the folded ones with why not. */
export const evacuationTargets = (placement: Placement, from: PlacementColumn): MoveTarget[] => [
    ...placement.columns
        .filter((column) => column.key !== from.key)
        .map((column) => ({ key: column.key, label: column.label, machine: column.machine, column, verdict: evacuationVerdict(from, column) })),
    ...placement.folded.map((computer) => ({
        key: computer.key,
        label: computer.label,
        machine: computer.machine,
        column: undefined,
        verdict: evacuationVerdict(from, computer),
    })),
];

/** Whether a column offers "Move all to…": it holds a sandbox, and another computer takes sandboxes. */
export const evacuable = (placement: Placement, column: PlacementColumn): boolean => column.sandboxes.length > 0 && placement.columns.length > 1;

// ---- The plan, as the strip says it ----

/** What the plan says before the press: the room against what they hold, and how many will stay. */
export interface EvacuationWords {
    readonly room: string;
    /** The sandboxes whose own gate refuses them: they stay. */
    readonly staying: number;
    /** At least one can go and they fit: "Move all" is offered. */
    readonly go: boolean;
    /** The one reason every refused sandbox gives, said once rather than on each line (a target too old for all of them);
     * undefined when fewer than two stay or their reasons differ. */
    readonly sharedWhy: string | undefined;
}

const roomWords = (plan: SandboxEvacuatePlan): string => {
    const total = formatBinaryBytes(plan.totalBytes);
    if (plan.freeBytes === undefined) {
        return t(`sandbox.placement.evacuate.holdUnknown`, { total, to: plan.to.name });
    }
    return plan.fits
        ? t(`sandbox.placement.evacuate.hold`, { total, free: formatBinaryBytes(plan.freeBytes), to: plan.to.name })
        : t(`sandbox.placement.evacuate.noRoom`, { total, free: formatBinaryBytes(plan.freeBytes), to: plan.to.name });
};

export const evacuationWords = (plan: SandboxEvacuatePlan): EvacuationWords => {
    const refusals = plan.sandboxes.flatMap((sandbox) => (sandbox.plan.ok ? [] : [sandbox.plan.message]));
    const staying = refusals.length;
    const noneCan = plan.sandboxes.length > 0 && staying === plan.sandboxes.length;
    return {
        room: noneCan ? t(`sandbox.placement.evacuate.noneCan`, { to: plan.to.name }) : roomWords(plan),
        staying,
        go: plan.fits && !noneCan,
        sharedWhy: staying > 1 && refusals.every((why) => why === refusals[0]) ? refusals[0] : undefined,
    };
};

// ---- The run ----

/** Where emptying a computer stands: the sandboxes in the order they go, which one goes now, and how it ended. */
export interface EvacuationProgress {
    /** The emptied computer's key (MachineRow.key), which the run is filed under. */
    readonly key: string;
    readonly from: string;
    readonly to: string;
    /** The target's host id: a sandbox the board lists there has arrived, whatever the stream managed to say. */
    readonly toHost: string;
    readonly order: readonly { readonly slug: string; readonly label: string }[];
    /** The one going now, by its place in `order`. */
    readonly at: number | undefined;
    readonly moved: readonly string[];
    readonly failed: readonly { readonly slug: string; readonly message: string }[];
    /** The page's own sandbox reached its handover: the rest is the window's watch. */
    readonly handover: boolean;
}

/** The sandboxes the plan lets go, in its order: what the run is asked to move, so one the gate refused is not tried. Pure. */
export const goingSlugs = (plan: SandboxEvacuatePlan): string[] => plan.sandboxes.filter((sandbox) => sandbox.plan.ok).map((sandbox) => sandbox.slug);

export const evacuationStarted = (key: string, plan: SandboxEvacuatePlan): EvacuationProgress => ({
    key,
    from: plan.from.name,
    to: plan.to.name,
    toHost: plan.to.hostId,
    order: plan.sandboxes.filter((sandbox) => sandbox.plan.ok).map((sandbox) => ({ slug: sandbox.slug, label: sandbox.label })),
    at: undefined,
    moved: [],
    failed: [],
    handover: false,
});

/** One line of the stream folded in. A sandbox's own move lines are its card's (useSandboxMove.ts), save the handover. */
export const foldEvacuationLine = (progress: EvacuationProgress, line: SandboxEvacuateLine): EvacuationProgress => {
    switch (line.kind) {
        case `sandbox`: {
            const known = progress.order.findIndex((entry) => entry.slug === line.slug);
            const order = known === -1 ? [...progress.order, { slug: line.slug, label: line.label }] : progress.order;
            return { ...progress, order, at: known === -1 ? order.length - 1 : known };
        }
        case `move`:
            return line.line.kind === `progress` && line.line.side === `daemon` && line.line.step === `handover` ? { ...progress, handover: true } : progress;
        case `done`:
            return { ...progress, at: undefined, moved: line.moved, failed: line.failed };
        case `error`:
            return progress;
    }
};

/** A sandbox's place in the run: still to go, going, gone, or stayed with why. */
export type EvacueeState = { readonly kind: `waiting` | `going` | `moved` } | { readonly kind: `failed`; readonly message: string };

export const evacueeState = (progress: EvacuationProgress, slug: string): EvacueeState => {
    const failed = progress.failed.find((entry) => entry.slug === slug);
    if (failed !== undefined) {
        return { kind: `failed`, message: failed.message };
    }
    if (progress.moved.includes(slug)) {
        return { kind: `moved` };
    }
    const place = progress.order.findIndex((entry) => entry.slug === slug);
    if (progress.at === undefined || place > progress.at) {
        return { kind: `waiting` };
    }
    return place === progress.at ? { kind: `going` } : { kind: `moved` };
};
