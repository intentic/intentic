import type { CapabilityFacts, ExtensionContext, IntenticApi } from "@intentic/extension-api";
import { bindHost } from "./host";
import { t } from "./i18n.js";
import { forgeInboxSource } from "./inboxSource";
import { badge, snapshotQuery, startPoll } from "./useInbox";

// A GitHub or GitLab connection on the Connections page: the cards the core's forge access reads through.
const forgeConnected = (capabilities: readonly CapabilityFacts[]): boolean =>
    capabilities.some((capability) => capability.kind === `cli` && (capability.config[`provider`] === `github` || capability.config[`provider`] === `gitlab`));

// Binds the host, starts the poll, then registers the Issues & PRs view and its items as the Inbox's forge findings.
// Capability-driven, as Pipelines is: it appears once GitHub or GitLab is connected, one board however many repositories,
// since the backend reads every mapped one and the view navigates them. A host with an Inbox (2.81.0) draws the items
// there and opens this board from their rows; an older one draws the board's own tile.
export const activate = (api: IntenticApi, context: ExtensionContext): void => {
    // The view needs its own backend: an older sandbox has none to read the forges with.
    if (api.backend.available !== true) {
        return;
    }
    bindHost(api);
    // Before the registration, so a tile can badge on its first render rather than a minute later.
    context.subscriptions.push(startPoll());
    context.subscriptions.push(
        api.views.register({
            id: `forge-inbox`,
            label: t(`title`),
            surface: `rail`,
            // `pull-request`, a branch folding back: what most of the board is. Pipelines wears `bolt`, so the two
            // forge tiles side by side stay apart.
            detect: (_repos, capabilities) => (forgeConnected(capabilities) ? [{ key: `forge-inbox`, title: t(`title`), icon: `pull-request` }] : []),
            // What the items owe the reader (owed.ts); viewing the board does not clear it.
            badge,
            warm: () => [snapshotQuery()],
            view: async () => (await import(`./InboxView.vue`)).default,
        }),
    );
    if (api.inbox !== undefined) {
        context.subscriptions.push(api.inbox.register(forgeInboxSource()));
    }
};
