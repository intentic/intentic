import type { IconName } from "../../icons/iconSets.js";
import { nameScore } from "../../lib/input/nameSearch.js";
import type { RoleLike } from "../brand/roleFace.js";

// Picker's option model: a flat list for simple choices, or labelled groups when options have families. Data, not
// markup; a custom glyph goes through the #icon slot instead.

export interface PickerOption<T extends string = string> {
    readonly value: T;
    readonly label: string;
    /** Quiet right-aligned annotation on the row (what Auto resolves to, a host's region, …). */
    readonly description?: string;
    // A wrapping sentence under the label, for options needing more than a name; `description` truncates instead.
    readonly hint?: string;
    /** Leading glyph for the row and the closed trigger. */
    readonly icon?: IconName;
    // Draws <RoleFace> instead of a glyph, in row and trigger; wins over `icon` when both are set.
    readonly face?: RoleLike;
    /** Monospace label, domains, repo paths, other machine names. */
    readonly mono?: boolean;
    readonly disabled?: boolean;
}

export interface PickerGroup<T extends string = string> {
    /** Omitted on an ungrouped leading block (e.g. an Auto row above the provider groups). */
    readonly label?: string;
    readonly options: readonly PickerOption<T>[];
}

export type PickerOptions<T extends string = string> = readonly PickerOption<T>[] | readonly PickerGroup<T>[];

/**
 * The groups a typed filter leaves, matched the way the palette matches (nameSearch.ts): every word, in any order, on the
 * option's own name first, else on its group, note and hint. Best first inside a group, and the group holding the best
 * match on top, so Enter takes what was meant. Nothing typed is the list as given.
 */
export const filterPickerGroups = <T extends string>(groups: readonly PickerGroup<T>[], query: string): readonly PickerGroup<T>[] => {
    if (query.trim() === ``) {
        return groups;
    }
    return groups
        .map((group) => {
            const scored = group.options
                .flatMap((option) => {
                    const about = `${group.label ?? ``} ${option.label} ${option.description ?? ``} ${option.hint ?? ``}`;
                    const score = nameScore(option.label, about, query);
                    return score === undefined ? [] : [{ option, score }];
                })
                .toSorted((left, right) => right.score - left.score);
            return { group: { ...group, options: scored.map(({ option }) => option) }, best: scored[0]?.score ?? 0 };
        })
        .filter(({ group }) => group.options.length > 0)
        .toSorted((left, right) => right.best - left.best)
        .map(({ group }) => group);
};

/** Panel-instance id prefixes for aria-activedescendant wiring; a module counter keeps concurrent pickers apart. */
let uid = 0;
export const nextPickerId = (): string => `pk-${++uid}`;

/** Both accepted shapes, as the one the panel renders: a flat list becomes a single unlabelled group. */
export const normalizePickerGroups = <T extends string>(options: PickerOptions<T>): readonly PickerGroup<T>[] => {
    const first = options[0];
    if (first === undefined) {
        return [];
    }
    return `options` in first ? (options as readonly PickerGroup<T>[]) : [{ options: options as readonly PickerOption<T>[] }];
};
