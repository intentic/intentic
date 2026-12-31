import type { ViewBadge } from "@intentic/extension-api";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { projectScope } from "../../../app/projectScope";
import { useAuth } from "../../../client/auth/useAuth";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { useRoles } from "../../sandbox/roles/useRoles";
import { trackBacklogAsks } from "../batches/useBacklogs";
import { watchRemoteSeen } from "../fleetScope";
import { useAgents } from "../useAgents";
import { findingsStanding } from "./asksStanding";
import { attentionOutsideProject, trackScopeInputs } from "./attentionOutside";

// What the agents tile shows, wherever it is drawn (the desktop rail's tile, the phone rail's): this sandbox's Attention
// count. What other sandboxes need is Home's to show.

// Attention cards, automation wakes held at the door, and lists whose agent asks something.
export const agentsAttention = computed<number>(() => useAgents().attention.value);

// The badge shown by every rail tile and tab.
export const agentsBadge = computed<ViewBadge | undefined>(() => {
    const total = agentsAttention.value;
    if (total <= 0) {
        return undefined;
    }
    const cards = t(`agents.agentsTile.needYou`, { count: total }, total);
    // The findings' card says a number of its own, so a 1 here over a 3 there needs its reason.
    const found = findingsStanding.value;
    const needYou = found > 1 ? t(`agents.agentsTile.needYouFindings`, { owed: cards, findings: t(`agents.batches.findingsCount`, { count: found }, found) }) : cards;
    // The count is the sandbox's; the board shows the open project. Saying how many sit outside it is what keeps a badge
    // over a quiet board from reading as a bug.
    const outside = attentionOutsideProject.value;
    const tooltip = outside > 0 && projectScope.value !== undefined ? t(`agents.agentsTile.needYouOutside`, { owed: needYou, outside, project: projectScope.value }) : needYou;
    return { count: total, tooltip };
});

// The tile's own watch, called once from the shared shell so desktop and mobile share one subscription.
export const watchAgentsScope = (): void => {
    // Marks a chat placed in another sandbox read while it's open in front of the user, as that sandbox's own board
    // would.
    watchRemoteSeen();
    const { can } = useAccess();
    trackBacklogAsks(computed(() => can(`backlogs.answer`)));
    const { roles } = useRoles();
    const { user } = useAuth();
    trackScopeInputs(
        roles,
        computed(() => user.value?.email),
    );
};
