import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { t } from "@intentic/ui/i18n";

// An install running from a source checkout instead of its pinned copy (dev mode), or pointed at one that is held, as
// one sentence. The Installed tile says it while closed and the extension's page leads with it, because what runs is not
// what the commit on the page names, and that is the first thing to know about it.
export const devLineOf = (extension: ExtensionSummary): string | undefined => {
    const current = extension.dev;
    if (current === undefined) {
        return undefined;
    }
    const where =
        current.conversation === undefined
            ? current.path
            : t(`sandbox.extensionRow.devInConversation`, { path: current.path, conversation: current.conversation });
    if (current.held !== undefined) {
        // The reason names the checkout itself ("the checkout at … is gone"), so the sentence says where only once.
        return t(`sandbox.extensionRow.devHeld`, { reason: current.held });
    }
    const running = t(`sandbox.extensionRow.devRunningFrom`, { where });
    const count = current.uncommitted ?? 0;
    return count === 0 ? running : `${running} · ${t(`sandbox.extensionRow.devUncommitted`, { count }, count)}`;
};

/** Where an extension's code comes from, in words. */
export const sourceWordsOf = (source: ExtensionSummary[`source`]): string => {
    switch (source) {
        case `builtin`:
            return t(`sandbox.extensionRow.sourceBuiltin`);
        case `workspace`:
            return t(`sandbox.extensionRow.sourceWorkspace`);
        default:
            return t(`sandbox.extensionRow.sourceInstalled`);
    }
};
