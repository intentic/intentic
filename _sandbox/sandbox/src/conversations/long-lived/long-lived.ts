import type { Identity } from "../registry/agents-store.js";

// WHICH CONVERSATIONS ARE KEPT FOR GOOD, the one place that says so. Most are opened for a task and finished with it; a
// long-lived one is used for one thing after another, so it is never finished and its memory has to be let go by other
// means. What follows from that reads this rather than the kind, here and on its card (sandbox-contract
// schemas/agents.ts `longLived`):
//   its memory     starts over by itself past a budget (session-rollover.ts), and by its person's hand (long-lived.routes.ts)
//   its keeping    no retention files, deletes or reclaims it (registry/archive.ts, registry/transcript-retention.ts,
//                  registry/quiet-checkouts/)
//   its composer   `/clear` opens a new topic in it rather than another conversation
// A new kind joins by being named here. What makes a home a home (whose it is, what it lands, its policy) is not this:
// that stays with `identity.home` (home/home-conversation.ts).
export const isLongLived = (identity: Pick<Identity, "home">): boolean => identity.home === true;
