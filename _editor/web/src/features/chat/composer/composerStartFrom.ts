import type { IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { branchLabel } from "../../../app/workspaceScope";
import { agentDisplayTitle } from "../../../models/agent-status/agentStatus-meta";
import { useChanges } from "../../../models/changes/useChanges";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { startFromFacts, startScopeOf } from "../../../models/fleet/branches/branchStart";
import { useAgents } from "../../../models/fleet/useAgents";

// WHERE A NEW AGENT STARTS, as the composer's "Start from" control reads it (composerMore.ts `startFrom`): the main line
// (a fresh copy of the shared workspace, the default), a branch of one repository (Conversation.pendingFromBranch), or
// another agent's copy taken as the reader's own ask (Conversation.pendingFreshOf, kind `ask`). A draft's to choose
// alone: once the first turn is taken the start is the card's to say. A fork, or a fresh session for a check, is a
// start of its own, with a strip of its own, and leaves this control out.

/** One pane's Start from: its open flag, what it is set to by name, and its part of the composer's situation. */
export const useStartFrom = (conversation: () => Conversation) => {
    const { repos } = useChanges();
    const { agentById } = useAgents();
    // The workspace's own repository's main line, else the first one's: what a new agent starts from by default.
    const mainLine = computed(() => {
        const row = repos.value.find((repo) => repo.repo === `root`) ?? repos.value[0];
        return row?.mainBranch ?? row?.branch;
    });
    const scope = computed(() => startScopeOf(conversation()));
    return {
        open: ref(false),
        mainLine,
        scope,
        // The branch, or the agent whose copy it is, as the settings button says it once it is off the main line.
        name: computed(() => {
            const { agent, repo, branch } = scope.value;
            if (branch !== undefined) {
                return branchLabel({ repo, branch });
            }
            const origin = agent === undefined ? undefined : agentById(agent);
            return origin === undefined ? t(`agents.freshSession.anotherChat`) : agentDisplayTitle(origin);
        }),
        icon: computed((): IconName => (scope.value.branch === undefined ? `robot` : `git-branch`)),
        situation: computed(() => ({ ...startFromFacts(conversation()), mainLine: mainLine.value })),
    };
};
