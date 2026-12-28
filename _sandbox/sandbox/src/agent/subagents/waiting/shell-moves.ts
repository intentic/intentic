import { z } from "zod";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import { markSpentByHand, unmarkSpentByHand } from "../../../usage/spent-by-hand.js";
import { listSubagentSessions } from "../subagents.js";
import { answer, move, type ServerTool } from "./moves.js";

// The moves only a shell makes (`agents list`, `agents providers --spent`), beside those a tool makes too (moves.ts), so a
// shell on a runner reaches its parent for them the same way: the children are listed there, and the allowance is its.

// Marking a model spent by hand, the last resort for a plan that reports nothing. `spent: false` unmarks.
const SPENT_FIELDS = {
    provider: z.string().min(1),
    model: z.string().min(1),
    // Absent marks every connected account of the provider, which is what a spent subscription usually means.
    account: z.string().min(1).optional(),
    spent: z.boolean().default(true),
    // Kept on the entry so whoever reads the mark later knows what it was about.
    why: z.string().max(200).optional(),
};

/** The shell's own moves for this conversation. */
export const shellMoves = (services: Services, conversationId: string): ServerTool[] => [
    move("list", {}, () => answer({ sessions: listSubagentSessions(services.conversations).filter((session) => session.conversationId === conversationId) })),
    move("spent", SPENT_FIELDS, async ({ provider, model, account, spent, why }) => {
        const asked = { provider, model, ...opt("account", account) };
        return answer(spent ? await markSpentByHand(services, { ...asked, ...opt("why", why) }) : await unmarkSpentByHand(services, asked));
    }),
];
