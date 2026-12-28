import { z } from "zod";

// WHAT OF A CONVERSATION'S NEWS HAS BEEN TOLD, kept on its record (agents-store.ts `news`) so a restart tells nothing
// twice. Written by the news desk alone (news-desk.ts), and read by the card's projection to each reader (auth/scope/card-news.ts).

export const NewsMarksSchema = z.object({
    // It waits on somebody since `at`, and that was told. Goes the moment it waits no more: the next time is news again.
    asks: z.object({ at: z.number() }).optional(),
    // The ending last told: of the turn answered at `turn` (AgentSummary.answeredAt), which is what makes it this ending
    // and not the one before, standing since `at`.
    finished: z
        .object({
            turn: z.number(),
            at: z.number(),
            // An assistant that answered words nobody typed and had nothing to say: over, and no news to anybody.
            quiet: z.literal(true).optional(),
            // It answered words a person sent, rather than a watch or another agent (news-desk.ts awaitedOf). Added
            // 2026-12-28, optional.
            awaited: z.literal(true).optional(),
        })
        .optional(),
});
export type NewsMarks = z.infer<typeof NewsMarksSchema>;
