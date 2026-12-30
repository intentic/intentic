import type { SkillTrialReading } from "@intentic/sandbox-contract/schemas/results";

// The tests of whether a skill helps, one in each state its page draws: over and worth keeping, over and no different, and
// still filling. The settings name them (daemon/account/settings.ts) and the skills list reads them (extensions/skills.ts).

const DAY = 86_400_000;
const daysAgo = (days: number): string => new Date(Date.now() - days * DAY).toISOString();
const side = (judged: number, right: number) => ({ judged, right, failed: Math.round((judged - right) / 4) });

export const RECORDED_TRIALS: Readonly<Record<string, SkillTrialReading>> = {
    "release-notes": { since: daysAgo(38), outcome: `helps`, with: side(150, 133), without: side(150, 114), side: 150, difference: { points: 13, low: 4, high: 21 } },
    "storefront-copy-review": { since: daysAgo(70), outcome: `same`, with: side(150, 119), without: side(150, 121), side: 150, difference: { points: -1, low: -10, high: 8 } },
    unsloppify: { since: daysAgo(9), outcome: `running`, with: side(46, 40), without: side(41, 33), side: 150 },
};
