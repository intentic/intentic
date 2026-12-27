import type { CallLink, Wants } from "../../models/calls/callLink";

// WHAT IS DRAWN OF EACH PERSON, told to their browser, which sends that much and no more (callLink.ts `want`): the stage's
// tiles and the small card's picture each say what they draw, and the largest of them is asked for. Nothing drawn, nothing
// sent: a call put away costs a voice.

const drawn = new WeakMap<CallLink, Map<string, Wants>>();
const NONE: Wants = { camera: 0, screen: 0 };

/** Says how many lines of a person's camera or screen `where` draws now: 0 for none. */
export const draws = (link: CallLink | undefined, where: string, kind: keyof Wants, lines: number): void => {
    if (link === undefined) {
        return;
    }
    const all = drawn.get(link) ?? new Map<string, Wants>();
    drawn.set(link, all);
    all.set(where, { ...(all.get(where) ?? NONE), [kind]: lines });
    const each = [...all.values()];
    link.want({ camera: Math.max(...each.map((wants) => wants.camera)), screen: Math.max(...each.map((wants) => wants.screen)) });
};
