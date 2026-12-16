import type { InvariantCheck } from "../invariants/invariants.js";

/*
 * No runtime invariant: the records live in one in-memory map and nowhere else, so there is no second copy for them to
 * disagree with. A lease that ran out and a record past its keeping are swept before every answer and by the one timer,
 * and a restart starts from an empty map.
 */

export const owner = "undertakings";

export const checks = (): readonly InvariantCheck[] => [];
