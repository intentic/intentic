import type { SecretGroup, SecretInventoryEntry } from "@intentic/sandbox-contract/schemas/secrets";
import { t } from "@intentic/ui/i18n";
import type { SecretRow } from "../secretRows";

// (2026-12-16) THE SECRETS PAGE BY WHAT EACH SECRET IS FOR. The daemon files every entry under a group
// (policy/secrets/secret-groups.ts in the contract: a person's pick, a stack, a computer, a service, a name prefix…); this turns
// rows into the page's sections and its "Needs attention" list. Sections used to be where a secret is stored (yours, a
// keyring's, a connection's), which split one API's three tokens and put fourteen of one stack's names in a flat list.

/** An entry's group: the daemon's, or for a daemon older than groups, the one where it is stored implies. */
export const groupOf = (entry: Pick<SecretInventoryEntry, `group` | `kind`>): SecretGroup => {
    if (entry.group !== undefined) {
        return entry.group;
    }
    if (entry.kind === `device`) {
        return { key: `@computers`, by: `computers` };
    }
    return entry.kind === `env` ? { key: `@other`, by: `other` } : { key: `@connections`, by: `connections` };
};

/** A group's name: its own, or the reader's word for one that has none. */
export const groupLabel = (group: SecretGroup): string => {
    if (group.name !== undefined) {
        return group.name;
    }
    switch (group.by) {
        case `computers`:
            return t(`sandbox.secretGroups.computers`);
        case `accounts`:
            return t(`sandbox.secretGroups.accounts`);
        case `connections`:
            return t(`sandbox.secretGroups.connections`);
        default:
            return t(`sandbox.secretGroups.other`);
    }
};

// Groups with a name of their own come first, by name; the reader's own words after them, catch-alls last.
const BUILT_IN_ORDER = [`computers`, `accounts`, `connections`, `other`] as const satisfies readonly SecretGroup[`by`][];
const rankOf = (group: SecretGroup): number =>
    group.name === undefined ? 1 + BUILT_IN_ORDER.findIndex((by) => by === group.by) || BUILT_IN_ORDER.length : 0;

/** One section of the page: a group and the rows in it, in the order the rows came. */
export interface SecretSection {
    readonly key: string;
    readonly label: string;
    /** A name prefix (`ACME_PLATFORM`) is read character by character, as the names under it are. */
    readonly mono: boolean;
    /** The group's own name, the one a pick merges into; absent for a group the reader's words name. */
    readonly name?: string | undefined;
    readonly rows: readonly SecretRow[];
}

// A service's group takes its connection's own name ("GitHub") over its domain, when its connections agree on one.
const labelOf = (group: SecretGroup, rows: readonly SecretRow[]): string => {
    if (group.by === `service`) {
        const brands = new Set(rows.map((row) => row.brand).filter((brand) => brand !== undefined));
        if (brands.size === 1) {
            return [...brands][0] ?? groupLabel(group);
        }
    }
    return groupLabel(group);
};

const bucket = (rows: readonly SecretRow[]): Map<string, { group: SecretGroup; rows: SecretRow[] }> => {
    const buckets = new Map<string, { group: SecretGroup; rows: SecretRow[] }>();
    for (const row of rows) {
        const group = groupOf(row.entry);
        const held = buckets.get(group.key);
        if (held === undefined) {
            buckets.set(group.key, { group, rows: [row] });
        } else {
            held.rows.push(row);
        }
    }
    return buckets;
};

/** The rows as the page's sections, named groups first by name, then computers, accounts, connections and the rest. */
export const secretSections = (rows: readonly SecretRow[]): SecretSection[] =>
    [...bucket(rows).values()]
        .map(({ group, rows: held }) => ({
            rank: rankOf(group),
            section: {
                key: group.key,
                label: labelOf(group, held),
                mono: held.every((row) => groupOf(row.entry).by === `name`),
                name: group.name,
                rows: held,
            },
        }))
        .toSorted((left, right) => left.rank - right.rank || left.section.label.localeCompare(right.section.label))
        .map(({ section }) => section);

/** Several rows of one group owing the same thing, said once: fifteen identities too short to hide are one line. */
export interface AttentionCluster {
    readonly key: string;
    readonly label: string;
    readonly note: string;
    readonly rows: readonly SecretRow[];
}

export type AttentionItem = { readonly row: SecretRow } | { readonly cluster: AttentionCluster };

// Two of a kind still read as two rows; from three, the repetition is what a reader sees instead of the debt.
export const CLUSTER_MIN = 3;

/**
 * "Needs attention" in order, each run of one group's rows owing one thing folded into one item. The folded ones come
 * last: opened, their rows end the list, so nothing after them can be read as one more of them.
 */
export const attentionItems = (rows: readonly SecretRow[]): AttentionItem[] => {
    const keyOf = (row: SecretRow): string => `${groupOf(row.entry).key}\u0000${row.note ?? ``}`;
    const runs = new Map<string, SecretRow[]>();
    for (const row of rows) {
        runs.set(keyOf(row), [...(runs.get(keyOf(row)) ?? []), row]);
    }
    const singles: AttentionItem[] = [];
    const clusters: AttentionItem[] = [];
    const said = new Set<string>();
    for (const row of rows) {
        const key = keyOf(row);
        const run = runs.get(key) ?? [row];
        if (run.length < CLUSTER_MIN) {
            singles.push({ row });
            continue;
        }
        if (!said.has(key)) {
            said.add(key);
            clusters.push({ cluster: { key, label: labelOf(groupOf(row.entry), run), note: row.note ?? ``, rows: run } });
        }
    }
    return [...singles, ...clusters];
};

/** The groups a secret can be moved to: every group with a name of its own, as its section names it. */
export const movableGroups = (sections: readonly SecretSection[]): { readonly label: string; readonly name: string }[] =>
    sections.filter((section) => section.name !== undefined).map((section) => ({ label: section.label, name: section.name ?? section.label }));
