import type { AllowanceGroup, UsageWindow, WindowGates } from "../../schemas/providers/allowances.js";
import { gatesModel } from "./scope.js";
import { windowId } from "./ids.js";

/** A group as a reader declares it: its id, the provider's name for its models, and which models it meters. */
export interface GroupSpec {
    readonly id: string;
    readonly label?: string | undefined;
    readonly gates: WindowGates;
}

/**
 * One window as a reader read it, before it is placed: the group it belongs to, what the provider said of it, and
 * optionally its own id (else windowId names it) and the models it narrows its group to (else the group's).
 */
export interface MeterSpec extends Omit<UsageWindow, "id" | "gates" | "within"> {
    readonly group: GroupSpec;
    readonly id?: string | undefined;
    readonly gates?: WindowGates | undefined;
}

// Whether every model `inner` gates is one `outer` gates too. `none` holds only `none`: a window that binds nothing
// spends into one that binds nothing.
const covers = (outer: WindowGates, inner: WindowGates): boolean => {
    if (outer === "none" || inner === "none") {
        return outer === inner;
    }
    return outer === "all" || (inner !== "all" && inner.models.every((name) => gatesModel(outer, { id: name })));
};

const sameScope = (left: WindowGates, right: WindowGates): boolean => covers(left, right) && covers(right, left);

/**
 * Whether a turn spending `inner` spends `outer` too, both in one group: `outer` gates every model `inner` does and runs
 * at least as long, and on one length gates more. A window whose length nothing states holds nothing and sits in
 * nothing: where it belongs is unknown.
 */
export const spendsInto = (outer: UsageWindow, inner: UsageWindow): boolean => {
    if (outer.id === inner.id || outer.periodSeconds === undefined || inner.periodSeconds === undefined || !covers(outer.gates, inner.gates)) {
        return false;
    }
    return outer.periodSeconds > inner.periodSeconds || (outer.periodSeconds === inner.periodSeconds && !sameScope(outer.gates, inner.gates));
};

// -1 where `left` gates strictly more models than `right`, 1 where fewer, else 0.
const widerFirst = (left: WindowGates, right: WindowGates): number => {
    const holdsRight = covers(left, right);
    const holdsLeft = covers(right, left);
    return holdsRight === holdsLeft ? 0 : holdsRight ? -1 : 1;
};

// Longest first, wider before narrower on one length, a length nothing states last; ties keep the reader's order.
const order = (windows: readonly UsageWindow[]): UsageWindow[] =>
    windows
        .map((window, index) => ({ window, index }))
        .toSorted(
            (left, right) =>
                (right.window.periodSeconds ?? -1) - (left.window.periodSeconds ?? -1) ||
                widerFirst(left.window.gates, right.window.gates) ||
                left.index - right.index,
        )
        .map(({ window }) => window);

/**
 * A group with each window placed within the nearest window it spends into (spendsInto), ordered longest first. Run by
 * every reader as it files a reading and again wherever windows join or leave a group (a pool carried forward while the
 * provider stopped reporting it), so `within` always names a window the group holds.
 */
export const nestGroup = (group: AllowanceGroup): AllowanceGroup => {
    const windows = order(group.windows);
    const placed = windows.map((window): UsageWindow => {
        const holders = windows.filter((other) => spendsInto(other, window));
        // Containment is a strict order, so the holder that holds no other holder is the nearest one.
        const within = holders.find((other) => !holders.some((inner) => spendsInto(other, inner)))?.id;
        // The very window where its place holds, so a surface comparing readings by identity sees no change.
        if (window.within === within) {
            return window;
        }
        const { within: _was, ...rest } = window;
        return within === undefined ? rest : { ...rest, within };
    });
    return { ...group, windows: placed };
};

// A window holding only what its reader said: a field a reader passes as undefined (no reset published, no name given)
// is left out, so a reader passes what it read as it read it.
const stated = (reading: UsageWindow): UsageWindow => {
    const window: UsageWindow = { id: reading.id, utilization: reading.utilization, gates: reading.gates };
    if (reading.label !== undefined) {
        window.label = reading.label;
    }
    if (reading.resetsAt !== undefined) {
        window.resetsAt = reading.resetsAt;
    }
    if (reading.runsOutAt !== undefined) {
        window.runsOutAt = reading.runsOutAt;
    }
    if (reading.periodSeconds !== undefined) {
        window.periodSeconds = reading.periodSeconds;
    }
    if (reading.rounded !== undefined) {
        window.rounded = reading.rounded;
    }
    if (reading.lapsedAt !== undefined) {
        window.lapsedAt = reading.lapsedAt;
    }
    if (reading.missingSince !== undefined) {
        window.missingSince = reading.missingSince;
    }
    return window;
};

const emptyGroup = (spec: GroupSpec): AllowanceGroup => {
    const group: AllowanceGroup = { id: spec.id, gates: spec.gates, windows: [] };
    if (spec.label !== undefined) {
        group.label = spec.label;
    }
    return group;
};

/**
 * A reading's groups from the windows a reader read, in the order it declared their groups. One id is one window: the
 * first reading of it wins, since two figures for one window is an answer the reader does not understand, not a doubled
 * allowance.
 */
export const allowanceGroups = (meters: readonly MeterSpec[]): AllowanceGroup[] => {
    const groups = new Map<string, AllowanceGroup>();
    const seen = new Set<string>();
    for (const { group, id, gates, ...reading } of meters) {
        const scope = gates ?? group.gates;
        const named = id ?? windowId(group.id, reading.periodSeconds, scope, group.gates);
        if (seen.has(named)) {
            continue;
        }
        seen.add(named);
        groups.set(group.id, { ...(groups.get(group.id) ?? emptyGroup(group)), windows: [...(groups.get(group.id)?.windows ?? []), stated({ ...reading, id: named, gates: scope })] });
    }
    return [...groups.values()].map(nestGroup);
};
