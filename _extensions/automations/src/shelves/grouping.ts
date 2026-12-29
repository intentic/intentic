import type { AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { unwatchedPick } from "@intentic/sandbox-contract/schemas/roles";

// Which shelf an automation is filed on, so a page of fifty reads as a handful of named groups rather than two buckets.
// In order: the group it names itself, then the code chores, then the role it runs as (a set of jobs one role runs is
// one shelf without anybody naming it), then everything else. Shelves are keyed by their label, folded, so a group
// somebody named "Marketing" and the jobs the Marketing role runs land on the one shelf rather than two of one name.

export type ShelfKind = `group` | `chores` | `role` | `other`;

export interface ShelfOf {
    readonly key: string;
    readonly label: string;
    readonly kind: ShelfKind;
}

export interface Shelf extends ShelfOf {
    readonly automations: readonly AutomationSummary[];
}

// The shelf no automation names: the remainder.
const OTHER_KEY = `other`;

export interface ShelfWords {
    readonly chores: string;
    readonly other: string;
    // A role's display name by id; undefined for one this sandbox does not hold (gone, or not read yet).
    readonly roleLabel: (id: string) => string | undefined;
}

const keyOf = (label: string): string => label.trim().toLocaleLowerCase();

export const shelfOf = (automation: Pick<AutomationSummary, `group` | `chore` | `actsAs`>, words: ShelfWords): ShelfOf => {
    const named = automation.group?.trim();
    if (named !== undefined && named !== ``) {
        return { key: keyOf(named), label: named, kind: `group` };
    }
    if (automation.chore === true) {
        return { key: keyOf(words.chores), label: words.chores, kind: `chores` };
    }
    // A role that is gone still names the shelf, by its id: the row already says the role is missing, and filing it
    // under "Other" would hide which jobs went with it. No accounts named outright is the same as naming none.
    const actsAs = unwatchedPick(automation.actsAs);
    if (actsAs !== undefined) {
        const label = words.roleLabel(actsAs) ?? actsAs;
        return { key: keyOf(label), label, kind: `role` };
    }
    return { key: OTHER_KEY, label: words.other, kind: `other` };
};

// Switched off by the sandbox itself after a streak of failed runs (the daemon's quarantine, `quarantined`), rather than
// by somebody's hand; it stays that way until somebody switches it back on, which ends the mark.
export const switchedOffForFailing = (automation: Pick<AutomationSummary, `enabled` | `quarantined`>): boolean =>
    !automation.enabled && automation.quarantined !== undefined;

// The one state on this page that wants somebody: a last run that failed on an automation still switched on, or one the
// sandbox switched off for failing. One switched off by hand is not failing, whatever its last run did: somebody chose
// that. (2026-12-04: until then a switch-off by the sandbox dropped out of Errors too, so the one job it stopped vanished.)
export const isFailing = (automation: Pick<AutomationSummary, `enabled` | `runs` | `quarantined`>): boolean =>
    automation.enabled ? automation.runs[0]?.outcome === `error` : switchedOffForFailing(automation);

// The order shelves are read in: alphabetical, so a shelf never moves when a run lands, with the remainder last. A shelf
// named by a group outranks a role's label for how it is spelled, since somebody typed it.
export const shelvesOf = (automations: readonly AutomationSummary[], words: ShelfWords): Shelf[] => {
    const byKey = new Map<string, { of: ShelfOf; automations: AutomationSummary[] }>();
    for (const automation of automations) {
        const of = shelfOf(automation, words);
        const held = byKey.get(of.key);
        if (held === undefined) {
            byKey.set(of.key, { of, automations: [automation] });
        } else {
            held.automations.push(automation);
            if (of.kind === `group` && held.of.kind !== `group`) {
                held.of = of;
            }
        }
    }
    return [...byKey.values()]
        .map(({ of, automations: filed }) => ({
            ...of,
            automations: filed,
        }))
        .toSorted((left, right) => Number(left.kind === `other`) - Number(right.kind === `other`) || left.label.localeCompare(right.label));
};

/** The first line with anything on it, standing for a longer text. */
export const firstLineOf = (text: string): string => text.split(`\n`).find((line) => line.trim() !== ``)?.trim() ?? ``;

// What a row says under its name: its own one-line note, else the prompt's first line. A note that opens by naming the
// shelf it already sits on ("Marketing: replies on X" under Marketing, "Growth: …" under "Owen · Growth") drops that,
// since the heading above it just said so.
const LEAD = /^([^:\u2013\u2014\n]{1,40}?)\s*[:\u2013\u2014]\s+(.+)$/su;
export const gistOf = (automation: Pick<AutomationSummary, `note` | `prompt`>, shelfLabel: string | undefined): string => {
    const note = automation.note?.trim();
    if (note !== undefined && note !== ``) {
        const lead = LEAD.exec(note);
        const named = lead?.[1]?.trim().toLocaleLowerCase();
        const sitsOn = named !== undefined && named !== `` && shelfLabel?.toLocaleLowerCase().includes(named) === true;
        const rest = sitsOn ? lead?.[2] : undefined;
        return rest === undefined ? note : rest.charAt(0).toLocaleUpperCase() + rest.slice(1);
    }
    return firstLineOf(automation.prompt);
};
