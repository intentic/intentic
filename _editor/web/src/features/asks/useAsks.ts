import type { ViewBadge } from "@intentic/extension-api";
import { awaitsOwner } from "@intentic/sandbox-contract/schemas/automations";
import { isOpenNeed } from "@intentic/sandbox-contract/schemas/needs";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAuth } from "../../client/auth/useAuth";
import { useAccessRequests } from "../../client/sandbox/access/accessRequest";
import { useTier } from "../../client/sandbox/useTier";
import { awaitingUser } from "../../models/agent-status/agentStatus-standing";
import { agentDisplayTitle } from "../../models/agent-status/agentStatus-meta";
import { heardBy, type Reader } from "@intentic/sandbox-contract/schemas/agent-people";
import { waitKindOf } from "../../models/conversations/panel/pendingAsks";
import { useExtensions } from "../../models/extensions/useExtensions";
import { useAgents } from "../../models/fleet/useAgents";
import { useNeeds } from "../../models/needs/useNeeds";
import { askSources, asksOf } from "./askSources";
import {
    accessItem,
    type AskConversation,
    type AskItem,
    askOrder,
    asksBadgeOf,
    askSections,
    chatItem,
    extensionItem,
    facetTallies,
    installItem,
    needItem,
    wakeItem,
} from "./asksList";

/* THE WHOLE OF ASKS, gathered from the stores that already hold each part: the needs push, the fleet roster and its held
   wakes, the extensions list, the access requests and each extension's own module state. Every read here is one the shell
   makes anyway, so the rail's tile can count it with the page closed and nothing extra is fetched to do so. */
export function useAsks() {
    const needs = useNeeds();
    const { fleet, agentById, heldWakes } = useAgents();
    const { tier } = useTier();
    const { user } = useAuth();
    // A maintainer's yes: releasing a held wake, letting an extension run. Below it the daemon refuses either press, so
    // neither is listed as something this reader owes. People's requests are the owner's alone to read.
    const operates = computed(() => tierAtLeast(tier.value, `maintainer`));
    const { pending } = useExtensions();
    const { requests } = useAccessRequests(computed(() => tier.value === `owner`));

    // What waits on this reader, by the rule the Agents tile and the pushes follow: a conversation they took no part in
    // is somebody else's to answer, unless nobody took part and they run the sandbox (agent-people.ts heardBy).
    const reader = computed<Reader>(() => ({ email: user.value?.email, operates: operates.value }));
    const conversationOf = (id: string): AskConversation | undefined => {
        const agent = agentById(id);
        return agent === undefined ? undefined : { title: agentDisplayTitle(agent), running: agent.status === `running` };
    };
    const heard = (id: string): boolean => {
        const agent = agentById(id);
        return agent === undefined || heardBy(agent, reader.value, `asks`);
    };

    // A gate's card is still answerable in its chat once the turn that asked has ended, when nothing marks the chat awaiting.
    const askedIn = computed(() => new Set(needs.asks.value.filter(isOpenNeed).map((need) => need.conversationId)));

    const items = computed<readonly AskItem[]>(() => [
        ...needs.open.value.filter((need) => heard(need.conversationId)).map((need) => needItem(need, conversationOf(need.conversationId))),
        // This sandbox's own turns only: another box's card opens in that box, not in this page's chat.
        ...fleet.value
            .filter((agent) => agent.sandboxId === undefined && agent.archivedAt === undefined)
            .filter((agent) => awaitingUser(agent) || agent.attention.credential || askedIn.value.has(agent.id))
            .filter((agent) => heardBy(agent, reader.value, `asks`))
            .map((agent) => chatItem({ id: agent.id, title: agentDisplayTitle(agent), since: agent.updatedAt }, waitKindOf(agent) ?? `other`)),
        ...(operates.value ? heldWakes.value.filter(awaitsOwner).map(wakeItem) : []),
        ...requests.value.map((request) => accessItem(request, t(`sandbox.accessRequests.wants.${request.want}`))),
        ...(operates.value ? pending.value.map(installItem) : []),
        ...askSources().flatMap((entry) => asksOf(entry).map((ask) => extensionItem(entry, ask))),
    ]);

    return {
        items,
        ordered: computed(() => askOrder(items.value)),
        tallies: computed(() => facetTallies(items.value)),
        sections: (inView: readonly AskItem[]) => askSections(inView),
        // The rail reads this from the shell, and `items` rebuilds on every composer keystroke (the fleet carries each
        // chat's unsent mark). Keeping the previous object while count, tone and tooltip are unchanged is what stops a
        // keystroke from redrawing the whole rail.
        badge: computed<ViewBadge | undefined>((previous) => {
            const next = asksBadgeOf(items.value, (count) => t(`asks.badge`, { count }, count));
            return previous !== undefined &&
                next !== undefined &&
                previous.count === next.count &&
                previous.tone === next.tone &&
                previous.tooltip === next.tooltip
                ? previous
                : next;
        }),
    };
}
