import type { InvariantCheck } from "../invariants/invariants.js";

/*
 * No runtime invariant: the store holds no second copy of anything to disagree with. A snapshot exists once its
 * manifest is written (a folder without one is skipped, and a capture a crash left in `incoming/` is cleared on the first
 * read), retention re-plans from the manifests on every capture, and a restore walks both trees again before it writes.
 */

export const owner = "app-state";

export const checks = (): readonly InvariantCheck[] => [];
