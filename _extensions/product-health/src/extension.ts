import type { CapabilityFacts, ExtensionContext, IntenticApi } from "@intentic/extension-api";
import { bindHost } from "./host";
import { t } from "./i18n.js";
import { productHealthSource } from "./inboxSource";
import { badge, snapshotQuery, startPoll } from "./useHealth";

// A PostHog connection on the Connections page: the card this extension contributes.
const postHogConnected = (capabilities: readonly CapabilityFacts[]): boolean =>
    capabilities.some((capability) => capability.kind === `cli` && capability.config[`provider`] === `posthog`);

// Binds the host, starts the poll, then registers the Product health view and its findings as the Inbox's PostHog ones.
// Capability-driven, as Pipelines and Deployments are: it appears once PostHog is connected, one board however many
// projects are, since the backend reads every connection and the view names a row's connection when there is more than
// one. A host with an Inbox (2.81.0) draws the findings there and opens this board from their rows; an older one draws
// the board's own tile.
export const activate = (api: IntenticApi, context: ExtensionContext): void => {
    // Older sandboxes still supply the PostHog card through Connectors. The view needs its own backend.
    if (api.backend.available !== true) {
        return;
    }
    bindHost(api);
    // Before the registration, so a tile can badge on its first render rather than a minute later.
    context.subscriptions.push(startPoll());
    context.subscriptions.push(
        api.views.register({
            id: `product-health`,
            label: t(`title`),
            surface: `rail`,
            // `usage`, a chart: what the product's analytics say. `wave-pulse` is Activity's, and no rail tile wears this one.
            detect: (_repos, capabilities) => (postHogConnected(capabilities) ? [{ key: `product-health`, title: t(`title`), icon: `usage` }] : []),
            // What PostHog's findings owe the reader (owed.ts); viewing the board does not clear it.
            badge,
            warm: () => [snapshotQuery()],
            view: async () => (await import(`./ProductHealthView.vue`)).default,
        }),
    );
    if (api.inbox !== undefined) {
        context.subscriptions.push(api.inbox.register(productHealthSource()));
    }
};
