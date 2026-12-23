import type { InvariantCheck } from "../invariants/invariants.js";

/*
 * No runtime invariant: the notes are files in the workspace and stay the only record of what is noted. The ledger beside
 * them (note-uses.ts) only counts who opened which: a note it does not know reads as first seen now, and the daily pass
 * drops the entry of a file long gone, so neither side can be wrong about the other for good.
 */

export const owner = "notes";

export const checks = (): readonly InvariantCheck[] => [];
