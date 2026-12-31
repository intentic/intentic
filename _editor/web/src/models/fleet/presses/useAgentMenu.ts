import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAuth } from "../../../client/auth/useAuth";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { computerAgents, supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useTier } from "../../../client/sandbox/useTier";
import { startOperation } from "../../../workbench/operations/operations";
import { askConversationShare } from "../../share-links/shareLinkAsk";
import { useGuardrails } from "../../sandbox/guardrails/useGuardrails";
import { useSandboxSharedAccess } from "../../sandbox/useSandboxSharedAccess";
import { agentWork, assignAgent, tellWhenDone } from "../agentActions";
import { draftFreshSession } from "../freshSession";
import { useAgents } from "../useAgents";
import { type AgentMenuActions, type AgentMenuFacts, type ChatContacts, copySessionName, type MenuRoute } from "./agentMenu";
import { askConversationSettings } from "./conversationSettings";
import { pressStopFamily } from "./familyStop";
import { draftFollowUp } from "./followUp";
import { pressSendBooked } from "./sendBooked";
import { menuAccounts } from "./menuAccounts";
import { askUndoLanded } from "./undoLanded";

// What every surface drawing an agent's menu (agentMenu.ts) reads and does alike: the reader's reach, whose the
// sandbox is, the guardrails' own answer to asking first, and the presses that only write through the fleet store. A
// surface adds its own land (the board says a refusal on its strip, the chat as a toast, the page under its header) and
// whatever opens a field or a dialog only it draws. Each press here closes the menu, so its answer is the card moving and
// its refusal a receipt through the ledger (startOperation).

/** The facts and presses every agent menu shares; `anchor` is the element pressed, whose document the clipboard is asked of. */
export const useAgentMenu = (anchor: () => Element | undefined, chats?: ChatContacts) => {
    const { canShip } = useTier();
    const { can } = useAccess();
    const { user } = useAuth();
    const { sharedAccess } = useSandboxSharedAccess();
    const guardrails = useGuardrails();
    const { stopWatching, restore, archive } = useAgents();

    // An action stays out until the reader's access is known (useAccess), as every other offer of one does.
    const may = (route: MenuRoute): boolean => supportsRoute(route) && can(route);
    const facts = computed(
        (): Pick<AgentMenuFacts, `canShip` | `may` | `me` | `shared` | `proceedsByDefault` | `computer` | `accounts` | `contacts`> => ({
            canShip: canShip.value,
            may,
            me: user.value?.email,
            shared: sharedAccess.value,
            computer: computerAgents.value,
            accounts: menuAccounts,
            contacts: chats?.contacts,
            proceedsByDefault: guardrails.decide(`agents.questions`)?.rule === `allow`,
        }),
    );

    const act: Omit<AgentMenuActions, `land`> = {
        followUp: (agent) => draftFollowUp(agent),
        undo: (agent) => askUndoLanded(agent),
        startFresh: (agent, kind) => void draftFreshSession(agent, kind),
        share: (agent) => void askConversationShare(agent.id, agent.title),
        copySessionName: (branch) => void copySessionName(branch, anchor()),
        settings: (agent, selected) => askConversationSettings(agent, selected),
        claim: (agent) => {
            const to = user.value?.email;
            if (to !== undefined) {
                void startOperation(`${agentWork(agent.id)}/claim`, {
                    what: t(`agents.agentDetail.handingOver`, { name: agent.title ?? agent.id, to }),
                    // The card's owner moving is the answer; only a refusal says anything.
                    quiet: true,
                    failed: t(`agents.agentDetail.handOverFailed`),
                    task: () => assignAgent(agent.id, to, agent.sandboxId),
                });
            }
        },
        tellWhenDone: (agent, on) =>
            void startOperation(`${agentWork(agent.id)}/tell-when-done`, {
                what: t(`agents.agentSessionMenu.tellWhenDone`),
                // The menu closed on the press and a check in it is seen only on opening it again, so asking says so.
                quiet: !on,
                done: () => t(`agents.agentSessionMenu.tellWhenDoneSet`),
                failed: t(`agents.agentSessionMenu.notifyFailed`),
                task: () => tellWhenDone(agent.id, on, agent.sandboxId),
            }),
        follow: chats?.follow,
        sendBooked: (agent) => pressSendBooked(agent),
        stopAll: (agent) => pressStopFamily(agent),
        stopWatching: (id) => void stopWatching(id),
        restore: (ids) => void restore(ids),
        archive: (ids) => void archive(ids),
    };
    return { facts, act };
};
