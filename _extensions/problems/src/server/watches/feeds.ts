import { z } from "zod";
import type { Answered } from "./fetch.js";

/* A PROBLEM FEED's answer: the open problems of a service, as it tells them. Its `skills/problem-feed/SKILL.md` is the
   shape for whoever writes one. */

const PROBLEMS_MOST = 100;
const clipped = (most: number) => z.string().transform((text) => text.slice(0, most));
// A piece a list draws for the title: one with nothing in it is none.
const piece = (most: number) => z.string().trim().min(1).pipe(clipped(most)).optional().catch(undefined);

const FeedProblemSchema = z.object({
    id: z.string().min(1).max(200),
    severity: z.enum([`danger`, `warning`, `info`]).catch(`warning`),
    title: clipped(200),
    // The title in two pieces, for a list of many: what it is about, and what is wrong with it.
    subject: piece(40),
    state: piece(80),
    detail: clipped(4000).catch(``),
    url: z.url({ protocol: /^https?$/ }).optional().catch(undefined),
    since: z.iso.datetime({ offset: true }).transform((text) => Date.parse(text)).optional().catch(undefined),
});
export type FeedProblem = z.infer<typeof FeedProblemSchema>;

// One of each id, the first.
const distinct = (problems: readonly FeedProblem[]): FeedProblem[] => [...new Map(problems.toReversed().map((problem) => [problem.id, problem])).values()].toReversed();
const FeedSchema = z.object({ problems: z.array(FeedProblemSchema).transform((problems) => distinct(problems).slice(0, PROBLEMS_MOST)) });

/** The problems an answer lists, or why it lists none that can be read. */
export const feedOf = (answer: Answered): { readonly problems: readonly FeedProblem[] } | { readonly fault: string } => {
    if (answer.status === 401 || answer.status === 403) {
        return { fault: `Refused the key (HTTP ${answer.status})` };
    }
    if (answer.status < 200 || answer.status >= 300) {
        return { fault: `Answered HTTP ${answer.status}` };
    }
    const feed = FeedSchema.safeParse(answer.json);
    return feed.success ? { problems: feed.data.problems } : { fault: `Answered something other than a list of problems` };
};
