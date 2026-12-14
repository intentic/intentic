import type { InvariantCheck } from "../invariants/invariants.js";

/*
 * No runtime invariant: a link's record (share-links.json, in the auth root) is the only copy of its keys, and the
 * platform's own word on it (its state and counts) is asked for each time the list is, then written onto the record, so
 * there is no second local copy for either to drift from. A version is taken on the record before any blob is sent, so a
 * retry never reuses a blob id; that and the round trip are pinned by share-links.integration.test.ts.
 */

export const owner = "share-links";

export const checks = (): readonly InvariantCheck[] => [];
