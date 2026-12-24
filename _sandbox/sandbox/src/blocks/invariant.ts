import type { InvariantCheck } from "../invariants/invariants.js";

/*
 * No runtime invariant: the blocks are one document and the inputs one ledger, neither derived from the other. An input
 * stopped by a block no longer kept counts nowhere and holds nothing back, since every input is compared with the blocks
 * that stand as it arrives.
 */

export const owner = "blocks";

export const checks = (): readonly InvariantCheck[] => [];
