import type { ViewBadge } from "@intentic/extension-api";
import type { IconName } from "@intentic/ui";
import { computed } from "vue";
import { extensionsLoaded } from "../../extension-host/loader";
import { asksClaim } from "../../features/asks/askSources";
import { inboxClaims } from "../../features/inbox/inboxSources";
import { useCapabilities } from "../../models/capabilities/useCapabilities";
import { usePanels } from "../../models/extensions/usePanels";
import { type ActiveExtension, activationBadge, detectActivations, extensionPath } from "../../workbench/views/registry";
import type { RailTile } from "./railMemory";

// THE SECTIONS VIEWS ADD (core views and extensions alike), below the core tiles: what the two rails list and what the
// Android app's More page is told of (phone/nativeSections.ts), by one rule, so a view has a door in all three or in none.

type ExtensionTile = RailTile & { readonly badge?: ViewBadge };

// One tile per extension activation, each part added only when the activation states it.
export const extensionTile = (active: ActiveExtension): ExtensionTile => {
    const { extension, activation } = active;
    let tile: ExtensionTile = { id: extension.id, to: extensionPath(extension, activation), label: activation.title };
    if (activation.icon !== undefined) {
        // SAFETY: Activation.icon is an open string in the extension API, trusted to name an app icon; RailIcon
        // validates it (sectionIcon) and falls back to initials before drawing.
        tile = { ...tile, icon: activation.icon as IconName };
    }
    if (activation.monogram !== undefined) {
        tile = { ...tile, monogram: activation.monogram };
    }
    const badge = activationBadge(active);
    return badge === undefined ? tile : { ...tile, badge };
};

export function useRailSections() {
    const { panels, loaded: panelsRead } = usePanels();
    const { capabilities, loaded: capabilitiesRead } = useCapabilities();
    // Only rail-surface extensions get a tile; per-repo panels open from the Workspace tree instead. A view that is an
    // Inbox source's detail opens from the Inbox's rows (features/inbox/), and an Asks source's from the Asks page
    // (features/asks/), not a tile of its own.
    const sections = computed(() =>
        detectActivations(panels.value, capabilities.value).filter(
            ({ extension, owner }) => extension.surface === `rail` && !inboxClaims(owner, extension.id) && !asksClaim(owner, extension.id),
        ),
    );
    // True once extensions have run and panels and capabilities have answered; before that, and while either read has
    // failed, a missing tile is only not known, so the rail keeps the tiles it remembers (useRailMemory). A read this
    // reader's access refuses (`idle`, useSandboxQuery) has answered too: it brings no tile, and waiting on it held the
    // remembered ones for good.
    const answered = (read: { readonly state: string }): boolean => read.state === `ready` || read.state === `idle`;
    const settled = computed(() => extensionsLoaded.value && answered(panelsRead.value) && answered(capabilitiesRead.value));
    return { sections, settled };
}
