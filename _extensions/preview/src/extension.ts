import type { ExtensionContext, IntenticApi } from "@intentic/extension-api";
import { bindHost } from "./host";
import { t } from "./i18n.js";

// Binds the host, then registers Ports and Shared as sandbox-hub tabs, facts about the box rather than rail tiles.
// Ports covers what is listening; Shared lists everything shared, Live from this sandbox or as a Snapshot. Shared keeps
// the view id `public`, its address (`/sandbox/public`) and the hub's link to it from before it held everything.
export const activate = (api: IntenticApi, context: ExtensionContext): void => {
    bindHost(api);
    context.subscriptions.push(
        api.views.register({
            id: `ports`,
            label: t(`extension.ports`),
            surface: `sandbox`,
            detect: () => [{ key: `ports`, title: t(`extension.ports`), icon: `globe` }],
            view: async () => (await import(`./PortsView.vue`)).default,
        }),
        api.views.register({
            id: `public`,
            label: t(`extension.shared`),
            surface: `sandbox`,
            detect: () => [{ key: `public`, title: t(`extension.shared`), icon: `share` }],
            view: async () => (await import(`./SharedView.vue`)).default,
        }),
    );
};
