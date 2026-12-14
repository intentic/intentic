import type { ExtensionManifest } from "@intentic/extension-manifest";
import { automationOf } from "@intentic/sandbox-contract/models/agent-stack";
import type { OpeningExtension } from "@intentic/sandbox-contract/schemas/opening-extension";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { IconName } from "@intentic/ui";
import { isIconName } from "@intentic/ui/icons";
import { computed, type ComputedRef } from "vue";
import { useExtensions } from "../extensions/useExtensions";

// WHOSE RUNS A STACK IS (2026-12-14). An extension that starts an agent per item stacks its runs on one card, as an
// automation's runs are (sandbox-contract models/agent-stack.ts); the card and its tray name the extension, as the
// Extensions tab names it (its manifest's `name`, the part of its id after the publisher), drawn with its own mark.

/** The extension's name as the Extensions tab shows it: its id less the publisher. */
export const extensionNameOf = (extension: Pick<OpeningExtension, "id">): string => extension.id.slice(extension.id.indexOf(`.`) + 1);

/** What a card's stack of earlier runs is named for: its automation, else the extension whose runs they are. */
export const stackNameOf = (card: Pick<AgentSummary, "id" | "origin" | "extension">): string | undefined =>
    automationOf(card) ?? (card.extension === undefined ? undefined : extensionNameOf(card.extension));

/** How an extension is drawn: its own mark where it has one (BrandMark's tiers), else its glyph from the app's set. */
export interface ExtensionLook {
    readonly art?: string | undefined;
    readonly logo?: string | undefined;
    readonly icon: IconName;
}

const PLAIN: ExtensionLook = { icon: `extensions` };

/** Each installed extension's look by its id; one not installed here (removed, or another sandbox's) draws the plain glyph. */
const extensionLooks = (manifests: readonly ExtensionManifest[]): ReadonlyMap<string, ExtensionLook> =>
    new Map(
        manifests.map((manifest) => [
            `${manifest.publisher}.${manifest.name}`,
            {
                art: manifest.art,
                logo: manifest.logo,
                icon: manifest.icon !== undefined && isIconName(manifest.icon) ? manifest.icon : PLAIN.icon,
            },
        ]),
    );

/** The look of the extension whose run a card is, read from the extensions installed now. */
export const useExtensionLook = (): ComputedRef<(id: string) => ExtensionLook> => {
    const { extensions } = useExtensions();
    const looks = computed(() => extensionLooks(extensions.value.map((extension) => extension.manifest)));
    return computed(() => (id: string) => looks.value.get(id) ?? PLAIN);
};
