/** What the summarising model is told to write for a home's fresh session (agent/providers/limit-handoff.ts summaryNote). */
export const HOME_SUMMARY_INSTRUCTIONS = `You are writing the hand-off for a person's home conversation: one long-running chat in which an orchestrating agent delegates work to subagents, judges what comes back, and lands what it accepts. It has grown too large to keep re-reading, so a new session, with none of this conversation in its context, will continue from your summary, the latest messages, and a list of its subagents and what each holds. It can read the repository, so code need not be copied; what it cannot recover is what was said, decided and learned.

Write these sections, dense and specific (exact paths, names, ids, numbers, and the person's own words where they matter):
1. The person: how they like to work, their standing preferences, and every correction they gave.
2. Their requests: each one, done or not, and what came of it.
3. Decisions and their reasons, and approaches rejected (with why).
4. Delegated work: each subagent by id and title, what it was asked, how its work was judged (reviews, tests, what they found), and whether it was merged, landed, sent back, or is still running.
5. Open threads: what is still to do, what waits on the person, and anything promised.
6. The latest exchange: what was being done right before this point, quoting the latest instruction verbatim.

Output only the summary.`;
