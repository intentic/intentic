import type { CapabilityFacts, ExtensionContext, IntenticApi } from "@intentic/extension-api";
import { bindHost } from "./host";
import { t } from "./i18n.js";
import { badge, snapshotQuery, startBadge } from "./useInbox";

// A GitHub or GitLab connection on the Capabilities page: the cards the core's forge access reads through.
const forgeConnected = (capabilities: readonly CapabilityFacts[]): boolean =>
    capabilities.some((capability) => capability.kind === `cli` && (capability.config[`provider`] === `github` || capability.config[`provider`] === `gitlab`));

// Binds the host, starts the badge poll, then registers the Issues & PRs rail view. Capability-driven, as Pipelines is:
// the tile appears once GitHub or GitLab is connected, one tile however many repositories, since the backend reads every
// mapped one and the view navigates them.
export const activate = (api: IntenticApi, context: ExtensionContext): void => {
    // The view needs its own backend: an older sandbox has none to read the forges with.
    if (api.backend.available !== true) {
        return;
    }
    bindHost(api);
    // Before the registration, so a tile can badge on its first render rather than a minute later.
    context.subscriptions.push(startBadge());
    context.subscriptions.push(
        api.views.register({
            id: `forge-inbox`,
            label: t(`title`),
            surface: `rail`,
            // `pull-request`, a branch folding back: what most of the board is. Pipelines wears `bolt`, so the two
            // forge tiles side by side stay apart.
            detect: (_repos, capabilities) => (forgeConnected(capabilities) ? [{ key: `forge-inbox`, title: t(`title`), icon: `pull-request` }] : []),
            // What the items owe the reader (owed.ts); viewing the board does not clear it.
            badge: () => badge.value,
            warm: () => [snapshotQuery()],
            view: async () => (await import(`./InboxView.vue`)).default,
        }),
    );
};
