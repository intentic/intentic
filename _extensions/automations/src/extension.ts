import type { ExtensionContext, IntenticApi } from "@intentic/extension-api";
import { attentionBadge, automationsAttention, automationsQuery } from "./attention";
import { blocksQuery, catalogQuery, profilesQuery, rolesQuery, servicesQuery } from "./firstReads";
import { bindHost } from "./host";
import { t } from "./i18n.js";

// Binds the host handle, starts the badge's poll and registers the Automations rail view. Detection is unconditional:
// automations need no capability to enable, so the area always exists. The badge counts only what the sandbox switched
// off itself for failing (attention.ts); held wakes are cards on the Agents board, counted there.
export const activate = (api: IntenticApi, context: ExtensionContext): void => {
    bindHost(api);
    // Starts before the view registers, so the first render already has a badge.
    context.subscriptions.push(automationsAttention.start());
    context.subscriptions.push(
        api.views.register({
            id: `automations`,
            label: t(`extension.automations`),
            surface: `rail`,
            detect: () => [{ key: `automations`, title: t(`extension.automations`), icon: `clock` }],
            badge: attentionBadge,
            // The read the badge already made, so the page opens on its list rather than on a spinner, then what stands
            // around that list: its shelves, the blocked senders above it, the services and sources its rows name.
            warm: () => [automationsQuery(), rolesQuery(), blocksQuery(), catalogQuery(), servicesQuery(), profilesQuery()],
            view: async () => (await import(`./AutomationsView.vue`)).default,
        }),
    );
};
