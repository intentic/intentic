import type { IconName, Tone } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { StepCounts } from "./dataProtection";

// What each step's tile says before it is opened, by the guardrails' posture (useRecommends.ts). Secure asks for something,
// so its tiles count what is left: the changes to apply, the transfers outside the EEA, the office's open questions, and
// the documents as best after them. Comfort asks for nothing: the first two are ticked with one plain count, and
// Documents wears its glyph, since beside two ticks a lone "3" reads as the step still to do.

export const STEPS = [`protections`, `places`, `documents`] as const;
export type Step = (typeof STEPS)[number];

export interface StepTile {
    readonly key: Step;
    readonly title: string;
    /** Its counts, a line each: in a narrow tile, two joined on one line broke mid-phrase. */
    readonly line?: readonly string[];
    readonly note?: { readonly text: string; readonly tone: Tone } | undefined;
    /** Nothing left to do in it: its number becomes a tick. */
    readonly done: boolean;
    /** Drawn for the number where the steps have no order. */
    readonly icon?: IconName;
    /** The lines still being read, as the widths of their bars, so the tile is already the height it will be. */
    readonly pending?: readonly string[] | undefined;
}

export interface StepsRead {
    /** Undefined while the posture is being read. */
    readonly recommends: boolean | undefined;
    /** Undefined until the report is read. */
    readonly counts: StepCounts | undefined;
    readonly presetRead: boolean;
    readonly reportFailed: boolean;
    readonly presetFailed: boolean;
}

const protectionsTile = ({ recommends, counts, presetRead, reportFailed }: StepsRead): StepTile => {
    const tile = { key: `protections`, title: t(`sandbox.dataProtection.step.protections`) } as const;
    if (counts === undefined) {
        return { ...tile, done: false, pending: reportFailed ? undefined : recommends === true ? [`w-16`, `w-20`] : [`w-16`] };
    }
    if (recommends !== true) {
        // Not out of a total: "12 of 25" reads as thirteen left to do.
        return { ...tile, done: recommends === false, line: [t(`sandbox.dataProtection.tile.protectionsInPlace`, { count: counts.protectionsOn })] };
    }
    const line = [t(`sandbox.dataProtection.tile.protectionsOn`, { on: counts.protectionsOn, total: counts.protections })];
    // The recommendations are known only once the preset has answered; until then the tile says nothing about them.
    if (!presetRead) {
        return { ...tile, done: false, line };
    }
    return counts.changes > 0
        ? { ...tile, done: false, line, note: { text: t(`sandbox.dataProtection.tile.recommended`, { count: counts.changes }), tone: `warning` } }
        : { ...tile, done: true, line, note: { text: t(`sandbox.dataProtection.tile.allApplied`), tone: `success` } };
};

const placesTile = ({ recommends, counts, reportFailed }: StepsRead): StepTile => {
    const tile = { key: `places`, title: t(`sandbox.dataProtection.step.places`) } as const;
    if (counts === undefined) {
        // Under Secure the note under the counts too: a new sandbox's places usually leave a question open.
        return { ...tile, done: false, pending: reportFailed ? undefined : recommends === true ? [`w-16`, `w-24`, `w-28`] : [`w-16`] };
    }
    const inUse = t(`sandbox.dataProtection.tile.places`, { count: counts.places });
    if (recommends !== true) {
        return { ...tile, done: recommends === false, line: [inUse] };
    }
    return {
        ...tile,
        done: false,
        line: [inUse, t(`sandbox.dataProtection.tile.outsideEea`, { count: counts.outsideEea }, counts.outsideEea)],
        note:
            counts.questions > 0
                ? { text: t(`sandbox.dataProtection.tile.questions`, { count: counts.questions }, counts.questions), tone: `warning` }
                : undefined,
    };
};

const documentsTile = ({ recommends, counts, presetRead, reportFailed, presetFailed }: StepsRead): StepTile => {
    const tile = {
        key: `documents`,
        title: t(`sandbox.dataProtection.step.documents`),
        line: [t(`sandbox.dataProtection.tile.documents`)],
        done: false,
    } as const;
    if (recommends !== true) {
        return recommends === false ? { ...tile, icon: `file` } : tile;
    }
    if (counts === undefined || !presetRead) {
        return { ...tile, pending: reportFailed || presetFailed ? undefined : [`w-24`] };
    }
    return counts.changes > 0 ? { ...tile, note: { text: t(`sandbox.dataProtection.tile.bestAfter`), tone: `neutral` } } : tile;
};

export const stepTiles = (read: StepsRead): readonly StepTile[] => [protectionsTile(read), placesTile(read), documentsTile(read)];
