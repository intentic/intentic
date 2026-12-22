import type { InvariantCheck } from "../invariants/invariants.js";

/*
 * No runtime invariant: alerts live in one in-memory map and nowhere else, so there is no second copy for them to
 * disagree with. One that lapsed is ended before every answer and by the one timer, and a restart starts from none.
 */

export const owner = "alerts";

export const checks = (): readonly InvariantCheck[] => [];
