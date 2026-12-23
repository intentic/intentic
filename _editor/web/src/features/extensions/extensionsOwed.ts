import type { ExtensionEntry } from "./useExtensionList";

// What waits for a person on the Extensions page, counted once for both places that say it before the page is read: the
// settings index's row (SandboxHub) and the page's Installed tab. Every number is read off the daemon's own list, so it
// is the same whichever tab is open and whether or not the registry was ever browsed here.

export interface ExtensionsOwed {
    /** Written in this workspace and waiting for a yes. */
    readonly approvals: number;
    /** Not working as it should: blocked, failed, refused, unreadable, drifted from this build, or a source checkout that can't run. */
    readonly broken: number;
    /** A newer release on offer that was not taken by itself. */
    readonly updates: number;
    readonly total: number;
    /** The worst of them: danger once anything failed, a warning while something waits, news when it is only updates. */
    readonly tone: `danger` | `warning` | `info`;
}

/** Whether an installed extension needs a person before it works as it should. */
export const inTrouble = ({ state, extension }: ExtensionEntry): boolean => state.attention || extension.dev?.held !== undefined;

export const NOTHING_OWED: ExtensionsOwed = { approvals: 0, broken: 0, updates: 0, total: 0, tone: `info` };

export const extensionsOwed = (list: {
    readonly entries: readonly ExtensionEntry[];
    readonly pending: readonly unknown[];
    readonly invalid: readonly unknown[];
    readonly unlisted: readonly unknown[];
}): ExtensionsOwed => {
    const troubled = list.entries.filter(inTrouble);
    const approvals = list.pending.length;
    const broken = troubled.length + list.invalid.length + list.unlisted.length;
    const updates = list.entries.filter((entry) => !inTrouble(entry) && entry.extension.update !== undefined).length;
    const failed = list.invalid.length > 0 || troubled.some((entry) => entry.state.variant === `danger`);
    return {
        approvals,
        broken,
        updates,
        total: approvals + broken + updates,
        tone: failed ? `danger` : approvals + broken > 0 ? `warning` : `info`,
    };
};
