import type { CapabilityFacts, ExtensionContext, IntenticApi } from "@intentic/extension-api";
import { bindHost } from "./host";
import { t } from "./i18n.js";
import { problemsSource } from "./inboxSource";
import { badge, polled, snapshotQuery, startPoll } from "./useProblems";

const CARDS: ReadonlySet<string> = new Set([`posthog`, `problem-feed`]);
const connected = (capabilities: readonly CapabilityFacts[]): boolean =>
    capabilities.some(({ kind, config }) => kind === `cli` && CARDS.has(String(config[`provider`])));

// Something is read: one of this extension's cards is connected, or a repository declares a check, which only the backend
// knows. Taken as so until the first read says otherwise, since a view that is not there yet sends whoever opens its
// address away.
const reading = (capabilities: readonly CapabilityFacts[]): boolean => polled.value === undefined || polled.value.watches.length > 0 || connected(capabilities);

// Binds the host, starts the poll, then registers the view and its findings as the Inbox's. One board however many
// sources there are, since the backend reads every one. A host with an Inbox draws the findings there and opens this board
// from their rows.
export const activate = (api: IntenticApi, context: ExtensionContext): void => {
    // A sandbox older than this extension has no backend for it, and no snapshot to draw.
    if (api.backend.available !== true) {
        return;
    }
    bindHost(api);
    // Before the registration, so a tile can badge on its first render rather than a minute later.
    context.subscriptions.push(startPoll());
    context.subscriptions.push(
        api.views.register({
            id: `problems`,
            label: t(`title`),
            surface: `rail`,
            detect: (_repos, capabilities) => (reading(capabilities) ? [{ key: `problems`, title: t(`title`), icon: `exclamation-circle` }] : []),
            badge,
            warm: () => [snapshotQuery()],
            view: async () => (await import(`./ProblemsView.vue`)).default,
        }),
    );
    if (api.inbox !== undefined) {
        context.subscriptions.push(api.inbox.register(problemsSource()));
    }
};
