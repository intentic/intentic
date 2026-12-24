import { useT } from "@intentic/ui/i18n";
import { computed, type Ref } from "vue";
import { useAudience } from "../../../app/useAudience";
import type { useChanges } from "../../../models/changes/useChanges";
import { outgoingMark, outgoingSummary } from "../../../models/workspace/push/outgoingWork";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { type SidebarPanel, useLayout } from "../../../workbench/window/useLayout";

// THE WORKSPACE COLUMN'S HEAD (WorkspaceDesktop.vue): its parts as underlined tabs, and the head's one refresh, which
// re-reads whatever the open part shows, so it stands in the same corner for all three.

/** What the head needs from the restore points' panel, which owns their list. */
export interface HistoryRefresh {
    readonly refresh: () => void;
    readonly loading: boolean;
}

/**
 * The Changes part's chip: the count while there is work to review, then the outgoing mark, so a clean tree with commits
 * to push doesn't read as empty.
 */
export const useChangesChip = ({ count, outgoing }: Pick<ReturnType<typeof useChanges>, `count` | `outgoing`>) =>
    computed(() => {
        const work = outgoing.value;
        const mark = count.value > 0 || work === undefined ? {} : { mark: outgoingMark(work), markTitle: outgoingSummary(work) };
        return { badge: count.value, ...mark };
    });

export const useSidebarParts = (options: {
    readonly changes: ReturnType<typeof useChanges>;
    readonly refetchTree: () => Promise<object>;
    readonly treeLoading: Readonly<Ref<boolean>>;
    readonly history: Readonly<Ref<HistoryRefresh | undefined>>;
}) => {
    const t = useT();
    const layout = useLayout();
    const words = useVocabulary();
    const { maker } = useAudience();
    const { changes } = options;

    const changesChip = useChangesChip(changes);
    const sidebarMode = computed<SidebarPanel>({ get: () => layout.sidebarPanel.value, set: (value) => layout.setSidebarPanel(value) });
    // Changes shows its count, then the outgoing mark once zero, never empty.
    const sidebarModeOptions = computed(() => [
        // No hint on Files/Changes, the label already says it; Changes gets one only while the mark shows. A maker's
        // column is itself called Files, so its first part is "All files" rather than the heading said again.
        { label: maker.value ? t(`workspace.homeCover.allFiles`) : t(`shared.files`), value: `files` as const },
        // Both audiences get the panel, since the rail badges this count at both and a badge with nowhere to press is
        // only a nag; what differs is the panel behind it (SavePanel has no index and writes its own message).
        { label: words.value.changes, value: `changes` as const, ...changesChip.value },
        // Last and unbadged, so it stays the quiet one; its hint says what a restore point is, which its name does not.
        { label: words.value.restorePoints, value: `history` as const, title: words.value.restorePointsHint },
    ]);

    const partRefresh = computed(() => {
        const part = layout.sidebarPanel.value;
        if (part === `changes`) {
            const landing = changes.landing.value;
            return {
                run: (): void => void changes.refresh(),
                spinning: changes.fetching.value || changes.actionBusy.value,
                disabled: changes.actionBusy.value || changes.fetching.value || landing !== undefined,
                tip: landing === undefined ? t(`ui.action.refresh`) : t(`workspace.workspaceDesktop.landingNow`, { landing }),
                label: t(`workspace.workspaceDesktop.refreshChanges`),
            };
        }
        if (part === `history`) {
            const label = t(`workspace.historyPanel.refresh`, { toLowerCase: words.value.restorePoints.toLowerCase() });
            const history = options.history.value;
            return { run: (): void => history?.refresh(), spinning: history?.loading ?? false, disabled: false, tip: label, label };
        }
        const label = t(`workspace.workspaceDesktop.refreshFiles`);
        return { run: (): void => void options.refetchTree(), spinning: options.treeLoading.value, disabled: false, tip: label, label };
    });

    return { sidebarMode, sidebarModeOptions, partRefresh };
};
