import type { CapabilityField } from "@intentic/extension-manifest";

// A connected computer's access as three answers, the way a reader decides it: what its agents may do (Observe or Full
// control, since a computer connected here is most often one the sandbox works on as its own), whether the sandbox may
// hear and see its room, and whether a person in the editor may reach in. Simple draws those three; Advanced draws every
// switch under the answer it belongs to. The fourteen switches read as one flat list before (2026-12-09).

export type HostAccessGroupKey = `agents` | `room` | `people`;

// In render order, each group's switches in the order Advanced draws them.
const GROUPS: readonly { readonly key: HostAccessGroupKey; readonly keys: readonly string[] }[] = [
    { key: `agents`, keys: [`shell`, `write`, `roots`, `screen`, `control`, `sandboxes`, `destructive`, `admin`, `programs`] },
    { key: `room`, keys: [`hearOutput`, `hearMic`, `seeCamera`] },
    { key: `people`, keys: [`remoteView`, `remoteControl`, `remoteTerminal`] },
];

/** Whether every switch of a group is on, none is, or a mix of them. */
export type GroupAnswer = `all` | `none` | `some`;

export interface HostAccessGroup {
    readonly key: HostAccessGroupKey;
    /** Every field the group draws in Advanced, a folder list included. */
    readonly fields: readonly CapabilityField[];
    /** The group's switches, which its one answer in Simple sets together. */
    readonly switches: readonly CapabilityField[];
    readonly answer: GroupAnswer;
}

export interface HostAccessLayout {
    readonly groups: readonly HostAccessGroup[];
    readonly rest: readonly CapabilityField[];
}

const answerOf = (switches: readonly CapabilityField[], values: Readonly<Record<string, string>>): GroupAnswer => {
    const on = switches.filter((field) => values[field.key] === `on`).length;
    return on === 0 ? `none` : on === switches.length ? `all` : `some`;
};

/**
 * The form's fields in their groups, a group with none of them left out; `rest` keeps any field no group names, so a
 * switch added to the catalog is still drawn.
 */
export const hostAccessGroups = (fields: readonly CapabilityField[], values: Readonly<Record<string, string>>): HostAccessLayout => {
    const byKey = new Map(fields.map((field) => [field.key, field]));
    const groups = GROUPS.map(({ key, keys }) => {
        const held = keys.flatMap((name) => byKey.get(name) ?? []);
        const switches = held.filter((field) => field.boolean === true);
        return { key, fields: held, switches, answer: answerOf(switches, values) };
    }).filter((group) => group.fields.length > 0);
    const grouped = new Set(GROUPS.flatMap((group) => group.keys));
    return { groups, rest: fields.filter((field) => !grouped.has(field.key)) };
};

export interface GroupMix {
    readonly kind: `only` | `allBut`;
    readonly fields: readonly CapabilityField[];
}

/**
 * What a mixed group allows, in the fewer words: the switches that are on ("Only …") when they are fewer, else the ones
 * that are off ("All but …"). Undefined when the group is all on or all off, which its one control already says.
 */
export const mixOf = (group: HostAccessGroup, values: Readonly<Record<string, string>>): GroupMix | undefined => {
    if (group.answer !== `some`) {
        return undefined;
    }
    const on = group.switches.filter((field) => values[field.key] === `on`);
    const off = group.switches.filter((field) => values[field.key] !== `on`);
    return on.length <= off.length ? { kind: `only`, fields: on } : { kind: `allBut`, fields: off };
};

/** The folders a computer's agents are held to, as one line: undefined when none is named (the home folder). */
export const rootsLine = (roots: string | undefined): string | undefined => {
    const lines = (roots ?? ``)
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line !== ``);
    return lines.length === 0 ? undefined : lines.join(`, `);
};
