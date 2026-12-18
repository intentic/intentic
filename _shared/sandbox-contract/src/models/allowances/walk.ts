import type { AccountUsage, AllowanceGroup, UsageWindow } from "../../schemas/providers/allowances.js";
import { nestGroup } from "./build.js";

// Reading an account's allowance groups as the windows a turn spends, and changing windows in place. Every judgement
// reads windows (a turn spends each window that gates its model, whichever group holds it); the groups are where they
// live and how they nest.

/** Every window of a reading, group by group, each in its group's order. */
export const windowsOf = (usage: Pick<AccountUsage, "groups"> | undefined): readonly UsageWindow[] => (usage?.groups ?? []).flatMap((group) => group.windows);

/** The window with this id, wherever it is. */
export const windowById = (usage: Pick<AccountUsage, "groups"> | undefined, id: string): UsageWindow | undefined =>
    windowsOf(usage).find((window) => window.id === id);

/** The group holding the window with this id. */
export const groupOfWindow = (usage: Pick<AccountUsage, "groups"> | undefined, id: string): AllowanceGroup | undefined =>
    (usage?.groups ?? []).find((group) => group.windows.some((window) => window.id === id));

/** The windows a window spends into, nearest first: the week a five-hour session is within, and so on up. */
export const windowsAbove = (group: AllowanceGroup, window: UsageWindow): readonly UsageWindow[] => {
    const above: UsageWindow[] = [];
    let at: string | undefined = window.within;
    while (at !== undefined && !above.some((held) => held.id === at)) {
        const holder = group.windows.find((entry) => entry.id === at);
        if (holder === undefined) {
            break;
        }
        above.push(holder);
        at = holder.within;
    }
    return above;
};

/** How deep a window sits in its group: 0 at the top, 1 within a top window, and so on. */
export const windowDepth = (group: AllowanceGroup, window: UsageWindow): number => windowsAbove(group, window).length;

/**
 * A reading with each window replaced by what `change` makes of it, or dropped where it answers undefined; a group left
 * with no window is dropped, and one where anything changed is placed again (nestGroup). The very reading where nothing
 * changed, so a surface comparing readings by identity sees no change.
 */
export const mapWindows = <T extends Pick<AccountUsage, "groups">>(usage: T, change: (window: UsageWindow, group: AllowanceGroup) => UsageWindow | undefined): T => {
    let changed = false;
    const groups = usage.groups.flatMap((group) => {
        const windows = group.windows.flatMap((window) => {
            const next = change(window, group);
            if (next !== window) {
                changed = true;
            }
            return next === undefined ? [] : [next];
        });
        if (windows.length === group.windows.length && windows.every((window, index) => window === group.windows[index])) {
            return [group];
        }
        // Placed again: a window that changed may have taken another id or length (keepStatedLengths), and one that went
        // may have held others.
        return windows.length === 0 ? [] : [nestGroup({ ...group, windows })];
    });
    return changed ? { ...usage, groups } : usage;
};

/** A reading with these windows added to the groups they belong to (a group it lacks is added), then placed again. */
export const withWindows = <T extends Pick<AccountUsage, "groups">>(usage: T, added: readonly { readonly group: AllowanceGroup; readonly window: UsageWindow }[]): T => {
    if (added.length === 0) {
        return usage;
    }
    const groups = new Map(usage.groups.map((group) => [group.id, group] as const));
    for (const { group, window } of added) {
        const held = groups.get(group.id) ?? { ...group, windows: [] };
        groups.set(group.id, { ...held, windows: [...held.windows.filter((entry) => entry.id !== window.id), window] });
    }
    return { ...usage, groups: [...groups.values()].map(nestGroup) };
};

/** Each window with the group holding it, for a caller that needs both (a drawing, a log line). */
export const placedWindows = (usage: Pick<AccountUsage, "groups"> | undefined): readonly { readonly group: AllowanceGroup; readonly window: UsageWindow }[] =>
    (usage?.groups ?? []).flatMap((group) => group.windows.map((window) => ({ group, window })));
