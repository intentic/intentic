import type { ViewBadge } from "@intentic/extension-api";
import { sandboxPoll } from "@intentic/extension-api";
import type { AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { host } from "./host";
import { switchedOffForFailing } from "./shelves/grouping";
import { t } from "./i18n.js";

// What the Automations tile owes a person (2026-12-04): each automation the sandbox switched off itself after a streak of
// failed runs, a job that stopped without anybody choosing it. Its maker's phone is told once (the daemon's
// quarantineIfSpinning), but only while they are away; at a screen, this is where they see it. A failing automation still
// switched on is not counted, since it keeps trying and a badge per failed run is the noise the daemon's own pushes
// refuse; a point on its shelf and the page's Errors carry those.

// The page's own read of the list, which useAutomations shares, so the badge's read is the page's first paint.
export const automationsQuery = () => ({
    queryKey: host().sandbox.readKey(`automations.list`),
    queryFn: () => host().sandbox.rpc.automations.list(),
});

// Module state owned by activate(), so the tile says so with the page closed. Woken by writes to the manifest and the run
// ledger (the files the manifest declares), which is where a switch-off lands; the timer covers a wake that was missed.
// Exported whole, so a press on the page refreshes it after its write.
export const automationsAttention = sandboxPoll<readonly AutomationSummary[]>({
    host,
    everyMs: 10 * 60_000,
    initial: () => [],
    // Past the host's cache: a switch-on refreshes this, and a cached answer would leave the badge up. Kept while the poll
    // lives: unobserved and read every ten minutes, the entry was collected after five and added back at the next read,
    // twice a period of cache churn, and once more in a hidden tab after the backstop had stopped.
    read: async (api) => (await api.sandbox.fetch({ ...automationsQuery(), staleTime: 0, gcTime: Number.POSITIVE_INFINITY })).automations,
});

// THE TILE'S NUMBER IS THE ONLY ONE ON THE PAGE (2026-12-29, the owner: the shelves counted what they held, and none of
// those numbers was the one that had led there). A shelf in the rail and the group over the page wear it for their own part.
// Below maintainer nothing here is that reader's to switch back on: the daemon floors the switch.
export const switchedOffBadge = (automations: readonly AutomationSummary[]): ViewBadge | undefined => {
    const count = automations.filter(switchedOffForFailing).length;
    return count === 0 || !tierAtLeast(host().sandbox.role(), `maintainer`)
        ? undefined
        : { count, tone: `danger`, tooltip: t(`extension.switchedOff`, { count }, count) };
};

export const attentionBadge = (): ViewBadge | undefined => switchedOffBadge(automationsAttention.state.value);
