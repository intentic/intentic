import type { ExtensionManifest } from "@intentic/extension-manifest";
import { automationOf } from "@intentic/sandbox-contract/models/agent-stack";
import { parentOf } from "@intentic/sandbox-contract/models/agent-starter";
import type { OpeningExtension } from "@intentic/sandbox-contract/schemas/opening-extension";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { IconName } from "@intentic/ui";
import { isIconName } from "@intentic/ui/icons";
import { computed, type ComputedRef } from "vue";
import { sharedRead } from "../../lib/queries/sharedRead";
import { useExtensions } from "../extensions/useExtensions";
import { roleLabel } from "../jobs/jobWords";
import { useModelRoles } from "../jobs/useModelRoles";

// WHOSE RUNS A STACK IS (2026-12-14). An extension that starts an agent per item stacks its runs on one card, as an
// automation's runs are (sandbox-contract models/agent-stack.ts); the card and its tray name the extension, as the
// Extensions tab names it (its manifest's `name`, the part of its id after the publisher), drawn with its own mark.

/** The extension's name as the Extensions tab shows it: its id less the publisher. */
export const extensionNameOf = (extension: Pick<OpeningExtension, "id">): string => extension.id.slice(extension.id.indexOf(`.`) + 1);

/** What a card's stack of earlier runs is named for: its automation, else the extension whose runs they are. */
export const stackNameOf = (card: Pick<AgentSummary, "id" | "origin" | "extension">): string | undefined =>
    automationOf(card) ?? (card.extension === undefined ? undefined : extensionNameOf(card.extension));

/**
 * What the card of a stack is called (2026-12-17): its automation as the Automations tab names it, else its extension's
 * job as the Jobs page names it ("Documentation runs"), else the extension. A run's own title is minted afresh on every
 * run and said nothing the stack's name did not ("Execute X growth job" over `x-grow`), so the card goes by what its runs
 * are runs of, and each earlier run keeps its own title as its row in the tray. `jobLabel` answers undefined for a job
 * this sandbox does not serve (its extension removed, or another sandbox's). Undefined for a conversation a person or
 * another agent started, which rides no stack (board/places.ts placesOf).
 */
export const stackTitleOf = (
    card: Pick<AgentSummary, "id" | "origin" | "extension" | "startedBy">,
    jobLabel: (job: string) => string | undefined,
): string | undefined => {
    if (parentOf(card.startedBy) !== undefined) {
        return undefined;
    }
    const automation = automationOf(card);
    if (automation !== undefined || card.extension === undefined) {
        return automation;
    }
    return (card.extension.job === undefined ? undefined : jobLabel(card.extension.job)) ?? extensionNameOf(card.extension);
};

/** What a job is called, by its id; undefined until the jobs are read, or for one this sandbox does not serve. */
export const useJobLabel = (): ((job: string) => string | undefined) => {
    const { roles } = useModelRoles();
    return (job) => {
        const role = roles.value?.find((entry) => entry.id === job);
        return role === undefined ? undefined : roleLabel(role);
    };
};

/** `stackTitleOf` with the jobs this sandbox serves, for a card's title. */
export const useStackTitle = (card: () => Pick<AgentSummary, "id" | "origin" | "extension" | "startedBy">): ComputedRef<string | undefined> => {
    const jobLabel = useJobLabel();
    return computed(() => stackTitleOf(card(), jobLabel));
};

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

/** The look of the extension whose run a card is, read from the extensions installed now, once between every card. */
export const useExtensionLook = sharedRead((): ComputedRef<(id: string) => ExtensionLook> => {
    const { extensions } = useExtensions();
    const looks = computed(() => extensionLooks(extensions.value.map((extension) => extension.manifest)));
    return computed(() => (id: string) => looks.value.get(id) ?? PLAIN);
});
