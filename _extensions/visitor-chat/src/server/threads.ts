import type { ExtensionServerApi } from "@intentic/extension-api";
import { z } from "zod";
import { outboxKeyOf } from "./outbox.js";
import type { Outbox } from "./outbox.js";
import { newThread, type VisitorThread } from "./visitors/thread.js";

// THREADS FROM BEFORE THEIR CONVERSATIONS WERE KEPT HERE (2026-12-31): until then this backend remembered of each only its
// generation, when it last spoke and its count, in `threads.json`, and the outbox held what it had not collected. A thread
// written in again goes on from both: the agent still has its session for up to a week, so its generation must not start
// over, and a reply it never collected is in it. Nothing writes the file any more; remove this once no sandbox updates from
// a version that did.

const FormerThreadsSchema = z.record(z.string(), z.object({ generation: z.number().int().min(0), lastAt: z.number(), messages: z.number().int().min(0) }));

export type FormerThreads = (chat: string, conversation: string, now: number) => Promise<VisitorThread>;

/** A thread this backend has no conversation of, as it was left before, else new. */
export const formerThreads = (api: Pick<ExtensionServerApi, `document`>, outbox: Outbox): FormerThreads => {
    const file = api.document(`threads.json`, { parse: (raw) => FormerThreadsSchema.safeParse(raw).data, fallback: (): z.infer<typeof FormerThreadsSchema> => ({}), granularity: `record` });
    return async (chat, conversation, now) => {
        const [former, owed] = await Promise.all([file.read(), outbox.since(outboxKeyOf(chat, conversation), 0, now)]);
        const known = former[`${chat}:${conversation}`];
        const thread = newThread(chat, conversation, now, known?.generation);
        return {
            ...thread,
            counted: known?.messages ?? thread.counted,
            spokeAt: known?.lastAt ?? thread.spokeAt,
            messages: owed.replies.map((reply) => ({ ...reply, from: `agent` as const })),
            nextSeq: owed.cursor + 1,
            toldSeq: owed.cursor,
            owedSeq: owed.cursor,
        };
    };
};
