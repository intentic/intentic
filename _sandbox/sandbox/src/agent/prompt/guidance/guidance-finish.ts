/* WHAT A TASK HOLDS, AND WHAT ALONE A TURN LEAVES OPEN: guidance.ts's `finish` entry, in both its forms. */

// 2026-12-15, the owner: "User wants job done, not part done and part 'still open'." Of the 750 conversations in the two
// weeks before, 65 closed on a "Still open", "Not fixed" or "Left for you" section, and the owner spent at least five
// turns saying "continue on still open". Neither budget nor effort explained it: avenue-p5mz ran at xhigh with no budget
// line and no compaction, started fixing a bug it had found, and dropped it because the fix touched a shared event schema
// ("rare enough not to justify that reach"). The reasons given were the same across the 65: it predates this change, it
// sits in another package, it needs a shared schema, style or contract changed. Nothing in the guidance said such work
// was part of the task, and the checks note's "leave it" and the deliverables entry's "only what the task asks for" read
// as if it was not. The Stop hook asks once of a turn that writes the list anyway (run/stop-notes/left-open.ts).
// Main's failing checks stay CI's fix agent's (prompt/checks-note.ts).
export const FINISH =
    "Finish the job rather than list what is left of it: a bug, failing test, stale doc or the same flaw in a second " +
    "place that you find on the way is part of the task, even where it predates you, lives in another package or needs " +
    "a shared schema or style changed. Leave something open only where it needs what only a person can give (a " +
    "destructive or outward-facing step, a credential, a machine you cannot reach, a choice that is genuinely theirs) or " +
    "someone else already has it (another conversation, CI's fix agent), and say which.";

// The lean form (guidance.ts): the owner's own expectation, said as a fact rather than as how to work.
export const FINISH_LEAN =
    "The owner expects work finished: what turns up broken on the way is part of the task wherever it lives, and only " +
    "what needs a person (a destructive or outward-facing step, a credential, a machine out of reach, a choice that is " +
    "theirs) or what someone else already has is left open.";
