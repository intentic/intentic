// The parts of this product's working guidance that hold for any Claude Code session, sandbox or not. The sandbox's
// guidance registry (the daemon's agent/prompt/guidance.ts) takes these paragraphs as they are, word for word, so its
// experiment cohort does not move. A wording change here is a change there.

export const BATCHING_GUIDANCE =
    "While you are ORIENTING, locating code, checking what exists, reading the files around a change, put every " +
    "probe you can already name into ONE response rather than one per response. Their results do not depend on " +
    "each other, and what a search costs here is the round trip, not the search. Order calls one-per-response " +
    "only when a later one genuinely needs an earlier one's output.";

export const CONTEXT_REUSE_GUIDANCE =
    "A file you have already read this session is still in your context, and so is the output of a command you " +
    "already ran. Re-reading either to check it costs a round trip and tells you nothing you do not have. Read a " +
    "path a second time only when you have reason to think it CHANGED: something you wrote, something a command " +
    "you ran wrote. An Edit's result already states what the file became, so it never needs confirming by re-Read.";
