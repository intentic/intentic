import type { ViewBadge } from "@intentic/extension-api";
import { ICONS, sectionIcon } from "@intentic/ui/icons";
import { computed, watch } from "vue";
import { type NativeSection, tellNative } from "../../../app/environments/nativeApp";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useAsks } from "../../../features/asks/useAsks";
import { ASKS_VIEW_ID, RUN_VIEW_ID, sectionReachable } from "../../../workbench/views/registry";
import { railKey, type RailTile } from "../railMemory";
import { extensionTile, useRailSections } from "../railSections";

// THE PLACES VIEWS ADD, TOLD TO THE ANDROID APP (Asks, the Inbox, Automations, an extension's own): it draws no rail of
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

export function useNativeSections(): void {
    const { activeSandboxId } = useSandbox();
    const { sections, settled } = useRailSections();
    const { badge: asksBadge } = useAsks();
    const said = computed(() => {
        const sandbox = activeSandboxId.value;
        // Half a list would take a door away until the rest came: the app keeps the one it has until this one is whole.
        if (sandbox === undefined || !settled.value) {
            return undefined;
        }
        const list = sections.value
            .filter(({ extension }) => extension.id !== RUN_VIEW_ID)
            .map(extensionTile)
            .filter((tile) => sectionReachable(tile.to))
            .map((tile) => nativeSection(tile, tile.id === ASKS_VIEW_ID ? asksBadge.value : tile.badge));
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
