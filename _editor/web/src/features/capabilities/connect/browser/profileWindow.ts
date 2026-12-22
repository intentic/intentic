import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import { computed, type ComputedRef, type Ref } from "vue";
import { entryName } from "../../../../models/capabilities/catalogCopy";
import { entryIcon } from "../../../../models/capabilities/tiles";
import type { useCapabilityPairing } from "../../capabilityPairing";
import type { SiteMark } from "./BrowserOpening.vue";

type ProfileWindow = Pick<ReturnType<typeof useCapabilityPairing>, `profileCapability` | `profileLabel` | `profileMode`>;

/**
 * What the window on a connection's own browser is opened with: which connection, to do what, and whose browser it is, as
 * its tile draws it. A site with no brand of its own wears the icon it serves.
 */
export const useProfileWindow = (
    { profileCapability, profileLabel, profileMode }: ProfileWindow,
    selected: Readonly<Ref<CapabilityCatalogEntry | undefined>>,
    siteIcons: Readonly<Ref<ReadonlyMap<string, string>>>,
): ComputedRef<{ readonly capability: string; readonly label: string; readonly mode: `login` | `browse`; readonly mark: SiteMark }> =>
    computed(() => {
        const entry = selected.value;
        return {
            capability: profileCapability.value,
            label: profileLabel.value,
            mode: profileMode.value,
            mark: {
                name: entry === undefined ? profileLabel.value : entryName(entry),
                logo: entry?.logo,
                icon: entry === undefined ? undefined : entryIcon(entry),
                favicon: siteIcons.value.get(profileCapability.value),
            },
        };
    });
