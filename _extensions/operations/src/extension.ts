import type { ExtensionContext, IntenticApi } from "@intentic/extension-api";
import { bindHost } from "./host";
import { t } from "./i18n.js";
import { operationsSource } from "./inboxSource";
import { badge, polled, snapshotQuery, startPoll } from "./useOperations";

// Something is watched: a repository declares a check, or a problem feed is connected. Taken as so until the first read
// says otherwise, since a view that is not there yet sends whoever opens its address away.
const watching = (): boolean => polled.value === undefined || polled.value.watches.length > 0;

// Binds the host, starts the poll, then registers the view and its problems as the Inbox's.
export const activate = (api: IntenticApi, context: ExtensionContext): void => {
    if (api.backend.available !== true) {
        return;
    }
    bindHost(api);
    context.subscriptions.push(startPoll());
    context.subscriptions.push(
        api.views.register({
            id: `operations`,
            label: t(`title`),
            surface: `rail`,
            detect: () => (watching() ? [{ key: `operations`, title: t(`title`), icon: `server` }] : []),
            badge,
            warm: () => [snapshotQuery()],
            view: async () => (await import(`./OperationsView.vue`)).default,
        }),
    );
    if (api.inbox !== undefined) {
        context.subscriptions.push(api.inbox.register(operationsSource()));
    }
};
