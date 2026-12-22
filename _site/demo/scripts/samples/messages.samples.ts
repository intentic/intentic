import type { GroupSamples } from "./context.ts";

// A message's id is minted with the threads, so taking one's files is only ever refused (smoke-daemon.ts).
export const messagesSamples: GroupSamples<`messages`> = () => ({
    threads: undefined,
    thread: { id: `t-churn` },
    markRead: { id: `t-churn` },
    send: { to: `research`, text: `Thanks, that is what we needed.` },
    take: { id: `01900000-0000-7000-8000-000000000000`, dest: `briefs` },
    outbox: undefined,
    removeThread: { id: `t-logos` },
});
