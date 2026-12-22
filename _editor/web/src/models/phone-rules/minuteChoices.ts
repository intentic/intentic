// The lengths of time offered wherever minutes are picked rather than typed, with the one in hand among them.

const OFFERED: readonly number[] = [15, 30, 45, 60, 90, 120];

export const minuteChoices = (inHand?: number): readonly number[] =>
    inHand === undefined || OFFERED.includes(inHand) ? OFFERED : [...OFFERED, inHand].sort((left, right) => left - right);
