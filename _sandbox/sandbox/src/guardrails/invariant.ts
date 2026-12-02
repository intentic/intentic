import type { InvariantCheck } from "../invariants/invariants.js";

/* No runtime invariant: the owner's guardrails are one document read back through its own schema, and the only second
   copy is the service's snapshot, which every write through the service replaces before it answers and a fresh read
   replaces once a minute; a file that cannot be read is already answered with the stricter reading and shown as such. */

export const owner = "guardrails";

export const checks = (): readonly InvariantCheck[] => [];
