import type { ExtensionContext, IntenticApi } from "@intentic/extension-api";
import { bindHost } from "./host.js";
import { t } from "./i18n.js";

// Two views over one backend: the feed, a tile on the rail where it is read every day, and what it reads, follows,
// publishes and how it curates, a section of the sandbox's Settings, where configuration is looked for. Both are keyed
// `network`, so the feed stays at /ext/network and the section at Settings › network.
export const activate = (api: IntenticApi, context: ExtensionContext): void => {
    if (api.backend.available !== true) {return;}
    bindHost(api);
    context.subscriptions.push(
        api.views.register({
            id: "network", label: t("feedTitle"), surface: "rail",
            detect: () => [{ key: "network", title: t("feedTitle"), icon: "globe" }],
            view: async () => (await import("./NetworkView.vue")).default,
        }),
        api.views.register({
            id: "network-settings", label: t("title"), surface: "sandbox",
            detect: () => [{ key: "network", title: t("title"), icon: "globe" }],
            view: async () => (await import("./NetworkSettingsView.vue")).default,
        }),
    );
};
