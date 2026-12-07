import { staleRuntimeQueryKeys } from "@intentic/sandbox-contract/state/runtime-state";
import { pushedKeys, S2S_CONTACTS, S2S_OUTBOX, S2S_TASKS, S2S_THREAD, S2S_THREADS } from "../../lib/queryKeys";

// The daemon's `messages` push is the Messages page's only way to hear a message land, be delivered or be read without
// waiting out its poll: every read the page and its badge draw has to be one the push reaches, by the same name.

test(`the messages push reaches every read the Messages page and its badge draw`, () => {
    const reached = staleRuntimeQueryKeys([`messages`])
        .flatMap(pushedKeys)
        .map((key) => key.join(`/`));
    for (const family of [S2S_THREADS, S2S_THREAD, S2S_OUTBOX, S2S_CONTACTS, S2S_TASKS]) {
        expect(reached).toContain(family.every.join(`/`));
    }
});
