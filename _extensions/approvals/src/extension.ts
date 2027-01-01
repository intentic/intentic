import type { ExtensionContext, IntenticApi } from "@intentic/extension-api";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { effectScope } from "vue";
import { aheadRows, asksOf, type QueueSnapshot, settledRows } from "./board/asks";
import { queueReads } from "./board/reads";
import { bindHost } from "./host";
import { justApproved } from "./writes/justApproved";

// Binds the host and hands the queue to the Agents board, which draws all of it: what waits on a person, what is still to
// happen and what was done (board/asks.ts), each opened as this extension's own card (Whole.vue).
// 2026-09-30 to 2026-10-12 the count lived in the host's Needs you inbox, as one ask per decision, and from 2026-12-19 to
// 2026-12-31 on an Asks page. The queue kept a page of its own, Posts & actions, until 2027-01-01: for its last two days it
// held what the board did, and editing, dates and the history besides.

export const activate = (api: IntenticApi, context: ExtensionContext): void => {
    bindHost(api);
    const reads = effectScope(true);
    const queue = reads.run(queueReads);
    context.subscriptions.push({ dispose: () => reads.stop() });
    const held = (): QueueSnapshot => queue?.value ?? {};
    const source = api.asks?.register({
        // Below maintainer the daemon refuses every press, so nothing here is that reader's to answer; what was answered is
        // theirs to read all the same.
        asks: () => (tierAtLeast(api.sandbox.role(), `maintainer`) ? asksOf(held(), Date.now(), justApproved()) : []),
        ahead: () => aheadRows(held(), Date.now(), justApproved()),
        settled: () => settledRows(held()),
        card: async () => (await import(`./Whole.vue`)).default,
    });
    if (source !== undefined) {
        context.subscriptions.push(source);
    }
};
