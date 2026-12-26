import type { FixStanceSaid } from "@intentic/sandbox-contract/state/fix-stance";
import type { IconName } from "../icons/iconSets.js";
import { t } from "../i18n/index.js";
import { type Tone, toneHover, toneInk, toneRim } from "../lib/tone.js";

/* HOW A FIX STANCE IS DRAWN AND SAID, keyed by the kind and the code the contract's `fixStance` reads off a fleet summary. */

export interface FixStanceLook {
    readonly icon: IconName;
    readonly spin: boolean;
    // Two fields: a drawer needs ink without the box. Both come from tone.ts, which spells every tone out in full
    // since Tailwind can't read `text-${tone}`.
    readonly ink: string;
    readonly chip: string;
}

// The chip is a `.ui-chip`, which keeps its own resting fill: it takes the tone's rim and the tone arriving under the
// pointer, never the tint's fill.

const look = (tone: Tone, icon: IconName, spin = false): FixStanceLook => ({
    icon,
    spin,
    ink: toneInk(tone),
    chip: toneRim(tone, `strong`, toneHover(tone)),
});

const ENDED: FixStanceLook = look(`warning`, `exclamation-triangle`);

const LOOKS: Readonly<Record<string, FixStanceLook>> = {
    working: look(`info`, `spinner`, true),
    // `primary` is a scale step, not a role, so its tint exists only because tone.ts is built in this repo.
    "needs-you": look(`primary`, `exclamation-circle`),
    // `link` is not a tone: the one stance that is an offer to follow, in the link colour.
    ready: { icon: `download`, spin: false, ink: `text-link`, chip: `border-link/40 hover:bg-link/10` },
    landed: look(`success`, `check-circle`),
    waiting: look(`neutral`, `clock`),
    ended: ENDED,
};

export const fixStanceLook = (kind: string): FixStanceLook => LOOKS[kind] ?? ENDED;

// A stance as `fixStance` or an extension's wire carries it: its code, with the English words beside it.
export interface FixStanceSpoken {
    readonly said?: string | undefined;
    readonly label: string;
    readonly hint: string;
    readonly failure?: string | undefined;
    readonly files?: number | undefined;
}

// Typed by the contract's codes, so a new one is a build error until both its words exist.
const labels = (): Readonly<Record<FixStanceSaid, string>> => ({
    approval: t(`ui.fixStance.approval`),
    setup: t(`ui.fixStance.setup`),
    question: t(`ui.fixStance.question`),
    permission: t(`ui.fixStance.permission`),
    conflict: t(`ui.fixStance.conflict`),
    needsYou: t(`ui.fixStance.needsYou`),
    working: t(`ui.fixStance.working`),
    ready: t(`ui.fixStance.ready`),
    landed: t(`ui.fixStance.landed`),
    waiting: t(`ui.fixStance.waiting`),
    scheduled: t(`ui.fixStance.scheduled`),
    turnedAway: t(`ui.fixStance.turnedAway`),
    failed: t(`ui.fixStance.failed`),
    interrupted: t(`ui.fixStance.interrupted`),
    stopped: t(`ui.fixStance.stopped`),
    unchanged: t(`ui.fixStance.unchanged`),
    over: t(`ui.fixStance.over`),
});

const hints = (): Readonly<Record<FixStanceSaid, string>> => ({
    approval: t(`ui.fixStance.hint.approval`),
    setup: t(`ui.fixStance.hint.setup`),
    question: t(`ui.fixStance.hint.question`),
    permission: t(`ui.fixStance.hint.permission`),
    conflict: t(`ui.fixStance.hint.conflict`),
    needsYou: t(`ui.fixStance.hint.needsYou`),
    working: t(`ui.fixStance.hint.working`),
    ready: t(`ui.fixStance.hint.ready`),
    landed: t(`ui.fixStance.hint.landed`),
    waiting: t(`ui.fixStance.hint.waiting`),
    scheduled: t(`ui.fixStance.hint.scheduled`),
    turnedAway: t(`ui.fixStance.hint.turnedAway`),
    failed: t(`ui.fixStance.hint.failed`),
    interrupted: t(`ui.fixStance.hint.interrupted`),
    stopped: t(`ui.fixStance.hint.stopped`),
    unchanged: t(`ui.fixStance.hint.unchanged`),
    over: t(`ui.fixStance.hint.over`),
});

/** What a stance says, in the reader's language; the words it carries where its code is one this app does not know. */
export const fixStanceWords = ({ said = ``, label, hint, failure, files = 0 }: FixStanceSpoken): { readonly label: string; readonly hint: string } => {
    const known = new Map(Object.entries(labels())).get(said);
    const why = new Map(Object.entries(hints())).get(said);
    if (known === undefined || why === undefined) {
        return { label, hint };
    }
    const facts = [failure === undefined || failure === `` ? why : `${why} ${failure}`, files === 0 ? undefined : t(`ui.fixStance.filesLeft`, { count: files }, files)];
    return { label: known, hint: facts.filter((part) => part !== undefined).join(` `) };
};
