import type { GroupSamples } from "./context.ts";

// The first message the demo seeds (CHURN_ASK in daemon/s2s/s2sThreads.ts), sent from here, so its words are ours to change.
const ASKED = `01a00000-0000-7000-8000-000000000001`;

// A message's id is minted with the threads, so taking or playing one's files is only ever refused (smoke-daemon.ts).
export const messagesSamples: GroupSamples<`messages`> = () => ({
    threads: undefined,
    thread: { id: `t-churn` },
    markRead: { id: `t-churn` },
    send: { to: `research`, text: `Thanks, that is what we needed.` },
    react: { id: ASKED, emoji: `👍`, on: true },
    edit: { id: ASKED, text: `Can you split it by plan tier against September?` },
    typing: undefined,
    tellTyping: { id: `research`, on: true },
    take: { id: `01900000-0000-7000-8000-000000000000`, dest: `briefs` },
    mediaTicket: { id: `01900000-0000-7000-8000-000000000000`, name: `checkout-walkthrough.webm` },
    outbox: undefined,
    removeThread: { id: `t-logos` },
});
