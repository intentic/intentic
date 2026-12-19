import type { CapabilityFacts, ExtensionContext, IntenticApi } from "@intentic/extension-api";
import { ciBadge, ciRunsNow, startCiAttention } from "./attention/ciAttention";
import { ciRunsQuery } from "./ciRunsQuery";
import { pipelinesSource } from "./attention/inboxSource";
import { bindHost } from "./host";
import { t } from "./i18n.js";
import { claimRunUrl, describeRun, RUN_SIDE_VIEW, runHome } from "./runSide";

const forgeConnected = (capabilities: readonly CapabilityFacts[]): boolean =>
    capabilities.some(
        (capability) => capability.kind === `cli` && (capability.config[`provider`] === `github` || capability.config[`provider`] === `gitlab`),
    );

// Binds the host, starts the badge poll, then registers the Pipelines view, shown when a github/gitlab capability is
// present, not tied to specific repos, and its breakages as the Inbox's CI findings. A host with an Inbox (2.81.0) draws
// them there and opens a failed run's graph from their rows; an older one draws the board's own tile.
export const activate = (api: IntenticApi, context: ExtensionContext): void => {
    bindHost(api);
    // Starts before the view registers, so the first render already has a badge.
    context.subscriptions.push(startCiAttention());
    context.subscriptions.push(
        api.views.register({
            id: `pipelines`,
            label: t(`extension.pipelines`),
            surface: `rail`,
            detect: (_repos, capabilities) =>
                forgeConnected(capabilities)
                    ? /* `bolt`, not `sitemap`. A CI pipeline IS a job graph, so `sitemap` was the apt glyph, but
                       * Workflows is a fan-out of agents and has the better claim on a tree, and two tiles sharing
                       * a silhouette in a 44px column is worse than either being slightly less apt (the argument
                       * ext-maintenance already made against `list-check`). A bolt says "this fires on its own and
                       * either lands or doesn't", which is the whole of what the tile reports. */
                      [{ key: `pipelines`, title: t(`extension.pipelines`), icon: `bolt` }]
                    : [],
            // Counts branches whose last commit failed; viewing the board does not clear it.
            badge: () => ciBadge(),
            // Board's initial read, sharing the entry usePipelines reads and the badge fills; scheduled at low priority.
            warm: () => [ciRunsQuery()],
            view: async () => (await import(`./PipelinesView.vue`)).default,
        }),
        // One run beside whatever the reader is doing: opened from a run link in a chat (the forge page an agent or a
        // ci-fix errand names), with the board one "Open in Pipelines" away.
        api.sideViews.register({
            id: RUN_SIDE_VIEW,
            describe: (input) => describeRun(input, ciRunsNow()),
            home: runHome,
            claim: (url) => claimRunUrl(url, ciRunsNow()),
            view: async () => (await import(`./PipelineRunSide.vue`)).default,
        }),
    );
    if (api.inbox !== undefined) {
        context.subscriptions.push(api.inbox.register(pipelinesSource()));
    }
};
