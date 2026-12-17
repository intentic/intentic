import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { useT } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import { useAudience } from "../../../../../app/useAudience";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { providerAccounts } from "../../../../../models/providers/providerAccounts";
import { modelLabelFor } from "../../../../../models/providers/providerCatalog";
import { useSessionFigure } from "../../../metrics/sessionFigure";
import { diffCount } from "../cardPresses";

// The rows a stack's card (an automation's or an extension's runs) keeps in its disc's hover rather than on its face
// (CardFacts `stacked`): the model and effort, the login, and its diff and geek metrics, which its title row draws only
// where they fit beside the title (CardStackFigures). Empty for any other card.
export const useStackSetupRows = (agent: () => FleetAgent, stacked: () => boolean): ComputedRef<{ label: string; value: string }[]> => {
    const t = useT();
    const { maker } = useAudience();
    const figure = useSessionFigure(() => agent().id);
    return computed(() => {
        const card = agent();
        if (!stacked() || maker.value) {
            return [];
        }
        const model = card.model === undefined ? providerLabel(card.provider) : modelLabelFor(card.provider, card.model);
        const diff = card.diff === undefined || card.diff.insertions + card.diff.deletions === 0 ? undefined : card.diff;
        const login = (providerAccounts.value[card.provider] ?? []).find((entry) => entry.id === card.account)?.label ?? ``;
        return [
            { label: t(`shared.model`), value: model },
            { label: t(`shared.account`), value: login },
            { label: t(`shared.changes`), value: diff === undefined ? `` : `+${diffCount(diff.insertions)} −${diffCount(diff.deletions)}` },
            // Another box's card has no reading here (SessionMetrics), so it says nothing rather than something stale.
            { label: t(`agents.liveMetrics.sessionUsage`), value: card.sandboxId === undefined ? (figure.value?.short ?? ``) : `` },
        ];
    });
};
