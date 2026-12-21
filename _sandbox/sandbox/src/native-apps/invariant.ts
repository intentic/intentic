import type { InvariantCheck } from "../invariants/invariants.js";

/* No runtime invariant: the Apps view holds no state of its own. Every read asks its sources afresh (the environment's declared apps and dpkg for the sandbox, each computer's machine agent and its ledger, an extension's backend), each the owner of what it says, so there is nothing here for a later sweep to find disagreeing with itself. */

export const owner = "native-apps";

export const checks = (): readonly InvariantCheck[] => [];
