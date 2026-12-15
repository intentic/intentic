import type { InvariantCheck } from "../invariants/invariants.js";

/*
 * No runtime invariant: the daily usage summary owns one record, /history/product-usage.json, which holds counts and
 * the last day dealt with. Its schema bounds every count, each write prunes what the summary no longer needs
 * (usage-tally.ts), and the mark only moves forward. Nothing else reads the counts, so a wrong one is a wrong count sent
 * once, never a state another subsystem acts on.
 */

export const owner = "product-usage";

export const checks = (): readonly InvariantCheck[] => [];
