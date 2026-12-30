import type { Ask, ExtensionContext, IntenticApi, ViewBadge } from "@intentic/extension-api";
import { sandboxPoll } from "@intentic/extension-api";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { asksOf, scopeOfAsk, type AskPresses } from "./owed/asks";
import { owedBadge, type QueueSnapshot } from "./owed/owed";
import { approveWithPasskey } from "./passkeyApprove";
import { bindHost, host } from "./host";
import { approvalsQuery } from "./useApprovals";
import { heldWakesQuery } from "./useHeldWakes";
import { hookRequestsQuery } from "./useHookRequests";
import { t } from "./i18n.js";

// Binds the host, then registers the board (posts, actions, held automations and hook sets: edited, scheduled, looked
// back on) and hands what it owes a person to the host's Asks page (asks.ts). Detection is unconditional (it's always in
// More and the palette). On a host with Asks (2.82.0) the board leaves the rail and the Asks tile counts its asks; on an
// older one it keeps its own tile, badged with what the queue owes (owed.ts).
// 2026-09-30 to 2026-10-12 the count lived in the host's Needs you inbox instead, as one ask per decision; the inbox
// left the editor, since every other tile already badged its own wait and this one was the only place that did not.
// Since 2026-12-19 the Asks tile replaces this one rather than sitting beside it, so the wait is still counted once.

// The queue as a person owes it, sandbox-scoped so one workspace's wait isn't read as another's. Driven by file writes
// under the two directories; hook sets live off /work, so while the page is closed the poll alone finds them. Held
// wakes are not read here: the board draws those, from its own read. Exported whole, because the view refreshes it on
// open, and a press there refreshes it after the write.
export const approvalsAttention = sandboxPoll<QueueSnapshot | undefined>({
    host,
    everyMs: 10 * 60_000,
    initial: () => undefined,
    read: async (api) => {
        // Past the host's cache: the page refreshes this after a press, and a cached answer would leave the badge up. Kept
        // while the poll lives: unobserved and read every ten minutes, each entry was collected after five and added back
        // at the next read, and collected once more in a hidden tab after the backstop had stopped.
        const [list, hooks] = await Promise.all([
            api.sandbox.fetch({ ...approvalsQuery(), staleTime: 0, gcTime: Number.POSITIVE_INFINITY }),
            // Refused below maintainer, where there is no yes to give. Above it, a failed read fails the poll, which then
            // keeps what it last saw rather than dropping the waiting hook sets.
            tierAtLeast(api.sandbox.role(), `maintainer`)
                ? api.sandbox.fetch({ ...hookRequestsQuery(), staleTime: 0, gcTime: Number.POSITIVE_INFINITY })
                : undefined,
        ]);
        return { list, hooks };
    },
});

// Below maintainer the queue is read-only (the daemon floors every press), so nothing here is that reader's to answer.
const queueBadge = (): ViewBadge | undefined =>
    tierAtLeast(host().sandbox.role(), `maintainer`) ? owedBadge(approvalsAttention.state.value) : undefined;

// The board's presses, as an ask makes them from the Asks page: the same writes, then the badge poll re-read, since the
// page answering is not this board and nothing else would clear what it drew. A refusal throws, and the host says it.
const presses: AskPresses = {
    save: async (item) => {
        await host().sandbox.rpc.approvals.upsert(item);
        approvalsAttention.refresh();
    },
    saveWithPasskey: async (item) => {
        await approveWithPasskey(item, async (upsert) => void (await host().sandbox.rpc.approvals.upsert(upsert)));
        approvalsAttention.refresh();
    },
    fix: async (id) => {
        await host().sandbox.rpc.approvals.fix({ id });
        approvalsAttention.refresh();
    },
    openBrowsers: () => host().navigate(host().links.browsers()),
    letHooksRun: async (digest) => {
        await host().sandbox.rpc.approvals.approveHooks({ digest });
        approvalsAttention.refresh();
    },
    keepHooksOff: async (digest) => {
        await host().sandbox.rpc.approvals.dismissHooks({ digest });
        approvalsAttention.refresh();
    },
};

// Same floor as the badge: below maintainer nothing here is that reader's to answer.
const queueAsks = (): readonly Ask[] => (tierAtLeast(host().sandbox.role(), `maintainer`) ? asksOf(approvalsAttention.state.value, presses) : []);

// The board, opened on the slice one ask belongs to.
const openAsk = (id: string): void => {
    const scope = scopeOfAsk(approvalsAttention.state.value, id);
    host().navigate(host().links.extension(`approvals`, undefined, { query: scope === undefined ? {} : { scope } }));
};

// The reads the badge already made, so the board opens on the queue rather than on a spinner; hook sets only for a
// reader the daemon answers them for.
const warm = () => [approvalsQuery(), heldWakesQuery(), ...(tierAtLeast(host().sandbox.role(), `maintainer`) ? [hookRequestsQuery()] : [])];

export const activate = (api: IntenticApi, context: ExtensionContext): void => {
    bindHost(api);
    context.subscriptions.push(approvalsAttention.start());
    // `api.asks` is absent on a host older than 2.82.0, which keeps the board's own badged tile instead.
    const asks = api.asks;
    context.subscriptions.push(
        api.views.register({
            id: `approvals`,
            label: t(`extension.approvals`),
            surface: `rail`,
            detect: () => [{ key: `approvals`, title: t(`extension.approvals`), icon: `send` }],
            badge: asks === undefined ? queueBadge : undefined,
            warm,
            view: async () => (await import(`./ApprovalsView.vue`)).default,
        }),
    );
    if (asks !== undefined) {
        context.subscriptions.push(asks.register({ view: `approvals`, asks: queueAsks, open: openAsk, warm }));
    }
};
