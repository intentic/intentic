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
import { agentWork, assignAgent, notifyFromAgent, tellWhenDone } from "../agentActions";
import { downloadBundle } from "./agentBundle";
import { isRemote } from "../fleetScope";
import { draftFreshSession } from "../freshSession";
import { useAgents } from "../useAgents";
import { type AgentMenuActions, type AgentMenuFacts, copySessionName, type MenuRoute, pressAutoApprove } from "./agentMenu";
import { pressStopFamily } from "./familyStop";
import { pressSendBooked } from "./sendBooked";
import { menuAccounts } from "./menuAccounts";

// What every surface drawing an agent's menu (agentMenu.ts) reads and does alike: the reader's reach, whose the
// sandbox is, the guardrails' own answer to asking first, and the presses that only write through the fleet store. A
// surface adds its own land (the board says a refusal on its strip, the chat as a toast, the page under its header) and
// whatever opens a field or a dialog only it draws. Each press here closes the menu, so its answer is the card moving and
// its refusal a receipt through the ledger (startOperation).

/** The facts and presses every agent menu shares; `anchor` is the element pressed, whose document the clipboard is asked of. */
export const useAgentMenu = (anchor: () => Element | undefined) => {
    const { canShip } = useTier();
    const { can } = useAccess();
    const { user } = useAuth();
    const { sharedAccess } = useSandboxSharedAccess();
    const guardrails = useGuardrails();
    const { stopWatching, restore, archive, setAutoApprove, setAvoidAccount, setProceed } = useAgents();

    // An action stays out until the reader's access is known (useAccess), as every other offer of one does.
    const may = (route: MenuRoute): boolean => supportsRoute(route) && can(route);
    const facts = computed(
        (): Pick<AgentMenuFacts, `canShip` | `may` | `me` | `shared` | `proceedsByDefault` | `computer` | `accounts`> => ({
            canShip: canShip.value,
            may,
            me: user.value?.email,
            shared: sharedAccess.value,
            computer: computerAgents.value,
            accounts: menuAccounts,
            proceedsByDefault: guardrails.decide(`agents.questions`)?.rule === `allow`,
        }),
    );

    const act: Omit<AgentMenuActions, `land`> = {
        startFresh: (agent, kind) => void draftFreshSession(agent, kind),
        share: (agent) => void askConversationShare(agent.id, agent.title),
        copySessionName: (branch) => void copySessionName(branch, anchor()),
        // One file holding the conversation's record and the sandbox's log lines about it (agentBundle.ts).
        exportBundle: (agent) => {
            const at = isRemote(agent) ? agent.sandboxId : undefined;
            void startOperation(`${agentWork(agent.id, at)}/bundle`, {
                what: t(`agents.agentSessionMenu.bundleGathering`),
                done: (name) => t(`agents.agentSessionMenu.bundleSaved`, { name }),
                failed: t(`agents.agentSessionMenu.bundleFailed`),
                task: () => downloadBundle(agent.id, at),
            });
        },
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
        notify: (agent, level) =>
            void startOperation(`${agentWork(agent.id)}/notify`, {
                what: t(`agents.agentSessionMenu.notifyLabel`),
                // The check moving to the row is the answer; only a refusal says anything.
                quiet: true,
                failed: t(`agents.agentSessionMenu.notifyFailed`),
                task: () => notifyFromAgent(agent.id, level, agent.sandboxId),
            }),
        tellWhenDone: (agent, on) =>
            void startOperation(`${agentWork(agent.id)}/tell-when-done`, {
                what: t(`agents.agentSessionMenu.tellWhenDone`),
                // The menu closed on the press and a check in it is seen only on opening it again, so asking says so.
                quiet: !on,
                done: () => t(`agents.agentSessionMenu.tellWhenDoneSet`),
                failed: t(`agents.agentSessionMenu.notifyFailed`),
                task: () => tellWhenDone(agent.id, on, agent.sandboxId),
            }),
        sendBooked: (agent) => pressSendBooked(agent),
        stopAll: (agent) => pressStopFamily(agent),
        stopWatching: (id) => void stopWatching(id),
        setProceed: (agent, answer) =>
            void startOperation(`${agentWork(agent.id)}/proceed`, {
                what: t(`agents.agentSessionMenu.proceedLabel`),
                // The row's words flipping are the answer; only a refusal says anything.
                quiet: true,
                failed: t(`agents.agentSessionMenu.proceedFailed`),
                task: () => setProceed(agent.id, answer),
            }),
        avoidAccount: (agent, account, avoid) =>
            void startOperation(`${agentWork(agent.id)}/accounts`, {
                what: t(`agents.agentSessionMenu.accountsLabel`),
                // The check moving is the answer; only a refusal says anything.
                quiet: true,
                failed: t(`agents.agentSessionMenu.accountsFailed`),
                task: () => setAvoidAccount(agent.id, account, avoid),
            }),
        setAutoApprove: (ids, on) => pressAutoApprove(setAutoApprove, ids, on),
        restore: (ids) => void restore(ids),
        archive: (ids) => void archive(ids),
    };
    return { facts, act };
};
