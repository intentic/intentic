import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef, type Ref } from "vue";
import { entryName } from "../../models/capabilities/catalogCopy";
import { CONNECTED } from "./model/slices";

// THE CONNECTIONS PAGE ON A PHONE IS THREE SCREENS, one inside another, each headed by its own name and left by the way
// back at its top: what is connected, the catalog its Add opens, and one entry's page. A desktop draws them beside one
// rail. Folded, that rail was a menu named "Connected" over all three, under a sentence on the slice and a filter: the
// first connection stood a third of the way down, an entry's page said two ways back and its own name last, and the way
// to add one was inside the menu. Devices is no slice here: it is a page of its own (sandbox/devices/DevicesView.vue).

export type PhoneScreen = `list` | `catalog` | `entry`;

/** How a connection list short enough to read whole is told from one that needs a filter over it. */
export const PHONE_FILTER_FLOOR = 8;

/** The classes of a pane that scrolls by itself on a desktop. A phone scrolls its page, and the pane is only its body. */
export const paneScroll = (mobile: boolean): string => (mobile ? `` : `scrollbar-stable min-h-0 flex-1 overflow-y-auto pr-2`);

export interface PhoneScreensHost {
    readonly mobile: Readonly<Ref<boolean>>;
    /** The tile the address names, whether or not it is known yet. */
    readonly tile: Readonly<Ref<string>>;
    readonly selected: Readonly<Ref<CapabilityCatalogEntry | undefined>>;
    /** The slice the address names, `` for none. */
    readonly scope: Readonly<Ref<string>>;
    /** Whether what is connected is still being read. */
    readonly reading: Readonly<Ref<boolean>>;
    readonly showingConnections: Readonly<Ref<boolean>>;
}

export const usePhoneScreens = (host: PhoneScreensHost) => {
    /** The screen a phone shows; undefined on a desktop, which shows the page's parts together. */
    const screen: ComputedRef<PhoneScreen | undefined> = computed(() => {
        if (!host.mobile.value) {
            return undefined;
        }
        if (host.tile.value !== ``) {
            return `entry`;
        }
        // Until the read lands, an address that names no slice is the list: what the page nearly always opens on.
        const listing = host.reading.value ? host.scope.value === `` || host.scope.value === CONNECTED : host.showingConnections.value;
        return listing ? `list` : `catalog`;
    });
    const title = computed(() => {
        switch (screen.value) {
            case `entry`:
                return host.selected.value === undefined ? `` : entryName(host.selected.value);
            case `catalog`:
                return t(`capabilities.capabilityRail.add`);
            default:
                return t(`shared.capabilities`);
        }
    });
    return { screen, title };
};
