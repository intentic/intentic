import type { IconName } from "@intentic/ui";
import type { ModelBadge } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { agentStatusMeta } from "../../../models/agent-status/agentStatus-meta";
import type { ConversationStatus } from "../../../models/conversations/session/conversation";
import { t } from "@intentic/ui/i18n";

// Chat UI metadata shared across surfaces: small presentational helpers (a model's badges, a tab's status icon). Model/provider/harness catalog lives in @intentic/sandbox-contract; live per-provider state
// and effort scale live in conversation.ts.

// Icon-only chips, label on the tooltip; the set matches the flags a provider actually reports.
export const badgeMeta = (): Record<ModelBadge, { label: string; icon: IconName }> => ({
    reasoning: { label: t(`chat.catalog.reasoning`), icon: `sparkles` },
    fast: { label: t(`chat.catalog.fast`), icon: `bolt` },
});

// The status icon classes for a conversation tab (live spinner / needs-input / error / idle dot).
// A tab's status glyph, bound straight onto an Icon.
export interface StatusGlyph {
    readonly name: IconName;
    readonly spin?: boolean;
    readonly class: string;
}

export const statusIcon = (status: ConversationStatus): StatusGlyph => {
    // An ending wears the board card's own glyph for it, so the tab and the card cannot draw one Stop two ways.
    if (status === `stopping` || status === `dismissing`) {
        const meta = agentStatusMeta(status);
        return { name: meta.icon, class: `text-2xs ${meta.class}` };
    }
    if (status === `streaming`) {
        return { name: `spinner`, spin: true, class: `text-2xs text-link` };
    }
    // The card corner's ink for the same ask (agentStatusMeta): info blue, apart from a working gold.
    if (status === `awaiting`) {
        return { name: `exclamation-circle`, class: `text-2xs text-info` };
    }
    if (status === `error`) {
        return { name: `exclamation-triangle`, class: `text-2xs text-danger` };
    }
    return { name: `circle-fill`, class: `text-[0.5rem] text-subtle` };
};

// What statusIcon's glyph means, for the screen readers that can't see it.
export const statusLabel = (status: ConversationStatus): string => {
    if (status === `stopping` || status === `dismissing`) {
        return agentStatusMeta(status).label;
    }
    if (status === `streaming`) {
        return t(`chat.catalog.working`);
    }
    if (status === `awaiting`) {
        return t(`shared.needs`);
    }
    if (status === `error`) {
        return t(`chat.catalog.error`);
    }
    return t(`chat.catalog.idle`);
};


