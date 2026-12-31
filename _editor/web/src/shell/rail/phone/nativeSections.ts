import type { ViewBadge } from "@intentic/extension-api";
import { t } from "@intentic/ui/i18n";
import { ICONS, sectionIcon } from "@intentic/ui/icons";
import { computed, watch } from "vue";
import { nativeDrawsCards, type NativeSection, tellNative } from "../../../app/environments/nativeApp";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { askSources, asksOf } from "../../../features/asks/askSources";
import { type InboxRow, owedBadgeOf } from "../../../features/inbox/inboxSources";
import { useOwedFindings } from "../../../features/inbox/useOwedFindings";
import { type ActiveExtension, INBOX_VIEW_ID, RUN_VIEW_ID, sectionReachable } from "../../../workbench/views/registry";
import { railKey, type RailTile } from "../railMemory";
import { extensionTile, useRailSections } from "../railSections";

// THE PLACES VIEWS ADD, TOLD TO THE ANDROID APP (the Inbox, Automations, an extension's own): it draws no rail of
// the web's, so its More page is their only door, and it cannot know which stand here, what they are called or what waits
// in them. The rail's own list and badges, less Apps, which is a tab of the app's dock.

/** A tile as the app's More lists it. */
export const nativeSection = (tile: RailTile, badge?: ViewBadge): NativeSection => {
    const icon = sectionIcon(tile.id, tile.icon);
    const says = [badge?.tooltip, badge?.running].filter((part) => part !== undefined && part !== ``).join(` · `);
    return {
        path: railKey(tile.to),
        label: tile.label,
        ...(icon === undefined ? {} : { glyph: ICONS[icon] }),
        ...(badge?.count === undefined || badge.count === 0 ? {} : { count: badge.count }),
        ...(badge?.tone === `danger` || badge?.tone === `warning` ? { tone: badge.tone } : {}),
        ...(says === `` ? {} : { says }),
    };
};

/**
 * What waits at a place whose count the board carries, for an app from before 2026-12-31, whose board drew its agents alone:
 * what the web's holds beside them (a view's asks, the findings that wait on the reader) is counted there at its own page.
 * Later ones draw those cards too (board/native/NativeBoardFeed.vue) and count them on their Agents tile, as the web does.
 */
export const besideBadge = ({ owner, extension }: Pick<ActiveExtension, "owner"> & { readonly extension: Pick<ActiveExtension["extension"], "id"> }, findings: readonly InboxRow[]): ViewBadge | undefined => {
    const words = (count: number): string => t(`inbox.badge.owed`, { count }, count);
    if (extension.id === INBOX_VIEW_ID) {
        return owedBadgeOf(findings, words);
    }
    const asks = askSources().flatMap((entry) => (entry.owner === owner && entry.source.view === extension.id ? asksOf(entry) : []));
    return asks.length === 0 ? undefined : { count: asks.length, tone: asks.some(({ broken }) => broken === true) ? `danger` : `info`, tooltip: words(asks.length) };
};

export function useNativeSections(): void {
    const { activeSandboxId } = useSandbox();
    const findings = useOwedFindings();
    const { sections, settled } = useRailSections();
    const said = computed(() => {
        const sandbox = activeSandboxId.value;
        // Half a list would take a door away until the rest came: the app keeps the one it has until this one is whole.
        if (sandbox === undefined || !settled.value) {
            return undefined;
        }
        const list = sections.value
            .filter(({ extension }) => extension.id !== RUN_VIEW_ID)
            .map((active) => ({ tile: extensionTile(active), beside: nativeDrawsCards() ? undefined : besideBadge(active, findings.value) }))
            .filter(({ tile }) => sectionReachable(tile.to))
            .map(({ tile, beside }) => nativeSection(tile, tile.badge ?? beside));
        return { sandbox, sections: list };
    });
    // By its words: badges are made anew on every poll and every keystroke in a composer.
    watch(
        () => JSON.stringify(said.value),
        () => {
            if (said.value !== undefined) {
                tellNative({ kind: `sections`, ...said.value });
            }
        },
        { immediate: true },
    );
}
