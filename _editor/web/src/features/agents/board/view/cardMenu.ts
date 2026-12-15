import { t } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, type Ref, ref } from "vue";
import { useTier } from "../../../../client/sandbox/useTier";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { agentWork } from "../../../../models/fleet/agentActions";
import { startOperation } from "../../../../workbench/operations/operations";
import { downloadBundle } from "../session/agentBundle";
import { askConversationShare } from "../../../../models/share-links/shareLinkAsk";
import { changesToRead, drillTarget, reviewAction } from "../../../../models/agent-status/agentStatus-attention";
import { unregistered } from "../../../../models/agent-status/agentStatus-standing";
import {
    type AgentMenuActions,
    type AgentMenuFacts,
    AUTO_APPROVE_ROUTE,
    autoApproveRows,
    copySessionName,
    filingRows,
    freshRows,
    joinGroups,
    landRows,
    pressAutoApprove,
    sessionNameRows,
    stopAllRows,
    watchRows,
} from "../../../../models/fleet/presses/agentMenu";
import { pressStopFamily } from "../../../../models/fleet/presses/familyStop";
import { boxNameOf, isRemote, openInSandbox } from "../../../../models/fleet/fleetScope";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { draftFreshSession } from "../../../../models/fleet/freshSession";
import { useAgentDrag } from "../useAgentDrag";
import { useAgents } from "../../../../models/fleet/useAgents";

// One menu for every card (forty cards cost one node, and only one is ever open), since a card's surface is otherwise
// all press and drag. It adds no actions, only a place to find the ones the card already offers, including glyphs that
// only appear on hover, and the occasional ones a small button would be mis-hit for. The rows any agent offers wherever
// its menu is drawn (land, a fresh session, its session name, a watch, filing) are models/fleet/agentMenu's, which the
// chat list's menu draws too; this file adds only the board's own around them.

// What the menu is told about a card beyond the card itself.
export interface MenuFacts extends AgentMenuFacts {
    readonly mobile: boolean;
    // The agent's page, read only when the menu offers it.
    readonly href: () => string;
    // Another sandbox's name, for the row that crosses to it.
    readonly boxName: string | undefined;
    // The reader may take the conversation's debug bundle: the daemon serves it and lets this reader read it (useAccess).
    readonly exportable?: boolean;
    // What only the card itself can do (its title's field, its reactions' picker), handed over by the card the menu was
    // opened on; a child's row and a card that offers neither hand nothing, and the menu leaves the rows out.
    readonly presses?: CardPresses;
}

// The presses a card makes on itself, which the board cannot reach any other way. Since the card's header keeps only its
// filing press and the ⋯ that opens this menu (AgentCard), these rows are where renaming and reacting live on a desktop.
export interface CardPresses {
    readonly rename?: () => void;
    readonly react?: () => void;
}

// The same, as the card hands them over: its reactions' picker opens from whatever element the menu was opened on.
export interface CardOwnPresses {
    readonly rename?: () => void;
    readonly react?: (from: HTMLElement | undefined) => void;
}

// What each row does.
export interface MenuActions extends AgentMenuActions {
    readonly focusAgent: (agent: FleetAgent) => void;
    readonly reviewAgent: (agent: FleetAgent) => void;
    // The card's own drill-in (useCardFocus.drillIn): the chat for an ask, the review page otherwise.
    readonly drillIn: (agent: FleetAgent) => void;
    readonly closeAgent: (agent: FleetAgent) => void;
    readonly openInSandbox: (sandboxId: string, agentId: string) => void;
    // Saves the conversation's debug bundle (session/agentBundle.ts): its transcript, how its turns ended, the sandbox's
    // log lines about it and the system prompt it ran on, as one file to analyse elsewhere.
    readonly exportTranscript: (agent: FleetAgent) => void;
    // The Share panel on the conversation: a link or a page of it, all of it or the turns picked there.
    readonly share: (agent: FleetAgent) => void;
}

// The BUNDLE route, asked of the daemon and of the reader's access alike.
const BUNDLE_ROUTE = `GET /fleet/{handle}/bundle` as const;

// Filing is the shared row; closing a never-registered card is just this browser's tab, the board's own.
const closeRows = (agent: FleetAgent, act: MenuActions): MenuItem[] =>
    unregistered(agent.status) ? [{ label: t(`ui.action.close`), icon: `times`, command: () => act.closeAgent(agent) }] : [];

// Beside the session's name, the conversation passed on: Share for a person to read (a link or a page, the chat's own
// look), then the debug bundle for looking into what the agent did, named as the agent page names it so the two are never
// taken for one another (2026-12-15: "Export transcript" here read as the way to share a session). A card the sandbox
// never registered has no record to give; another sandbox's card shares there, where its page opens.
const exportRows = (agent: FleetAgent, facts: MenuFacts, act: MenuActions): MenuItem[] => {
    if (unregistered(agent.status)) {
        return [];
    }
    return [
        ...(facts.here ? [{ label: t(`chat.chatTabList.share`), icon: `send`, command: () => act.share(agent) }] : []),
        ...(facts.exportable === true ? [{ label: t(`agents.agentSessionMenu.bundle`), icon: `download`, command: () => act.exportTranscript(agent) }] : []),
    ];
};

// The card's own presses, beside the name they act on.
const ownRows = ({ rename, react }: CardPresses = {}): MenuItem[] => [
    ...(rename === undefined ? [] : [{ label: t(`ui.action.rename`), icon: `pencil`, command: () => rename() }]),
    ...(react === undefined ? [] : [{ label: t(`agents.agentReactions.addReaction`), icon: `face-smile`, command: () => react() }]),
];

// The card's drill-in, beside the Open chat row above it, with one icon per destination: `comments` for the chat, `diff`
// for the agent's page. The page is always "View changes" (a link too, hoverable and Ctrl/Cmd-clickable into its own tab)
// and offered only when it has something on it (changesToRead). A verb answered in the chat ("Approve", "View error")
// gets its own row when it says more than Open chat does; one that leads to the page ("Review & land") is that page's
// row, not a second row to the same place under another name (2026-11-04).
const drillRows = (agent: FleetAgent, review: string | undefined, facts: MenuFacts, act: MenuActions): MenuItem[] => {
    if (facts.mobile) {
        return [];
    }
    const verb =
        review !== undefined && facts.here && drillTarget(agent) === `chat` && review !== t(`agents.agentStatus.openChat`)
            ? [{ label: review, icon: `comments`, command: () => act.drillIn(agent) }]
            : [];
    const page = changesToRead(agent)
        ? [{ label: t(`agents.agentStatus.viewChanges`), icon: `diff`, url: facts.href(), command: () => act.reviewAgent(agent) }]
        : [];
    return [...verb, ...page];
};

export const menuItemsFor = (agent: FleetAgent, facts: MenuFacts, act: MenuActions): MenuItem[] => {
    const review = facts.mobile ? undefined : reviewAction(agent);
    const { sandboxId } = agent;
    return joinGroups([
        [
            // The chat, here; another box's card opens its page, which is where the crossing lives (useCardFocus.focusAgent).
            facts.here
                ? { label: t(`agents.agentStatus.openChat`), icon: `comments`, command: () => act.focusAgent(agent) }
                : { label: t(`ui.action.open`), icon: `arrow-right`, command: () => act.focusAgent(agent) },
            ...drillRows(agent, review, facts, act),
            ...landRows(agent, facts, act),
        ],
        freshRows(agent, facts, act),
        ownRows(facts.presses),
        [...sessionNameRows(agent, act), ...exportRows(agent, facts, act)],
        // The one press here costing the whole shell, so it names where it goes; it reaches what a remote card's menu drops.
        facts.here || sandboxId === undefined
            ? []
            : [
                  {
                      label:
                          facts.boxName === undefined ? t(`agents.cardMenu.openInItsSandbox`) : t(`agents.cardMenu.openIn`, { name: facts.boxName }),
                      icon: `arrow-right`,
                      command: () => act.openInSandbox(sandboxId, agent.id),
                  },
              ],
        [...stopAllRows(agent, facts, act), ...watchRows(agent, facts, act)],
        autoApproveRows(agent, facts, act),
        [...filingRows(agent, facts, act), ...closeRows(agent, act)],
    ]);
};

// PrimeVue opens a menu where its event says. A press from the keyboard (Enter on the card's ⋯, the menu key on the card)
// says 0,0, the screen's corner, so the menu hangs from the bottom-left of the element pressed instead.
const menuEventAt = (event: MouseEvent): MouseEvent => {
    const target = event.currentTarget;
    if (event.clientX !== 0 || event.clientY !== 0 || !(target instanceof Element)) {
        return event;
    }
    const box = target.getBoundingClientRect();
    return new MouseEvent(event.type, { clientX: box.left, clientY: box.bottom });
};

export interface MenuHost {
    readonly mobile: Readonly<Ref<boolean>>;
    // What a press on a card does (useCardFocus), and where its page is.
    readonly focus: Pick<MenuActions, `focusAgent` | `reviewAgent` | `drillIn` | `closeAgent`> & {
        readonly agentHref: (agent: FleetAgent) => string;
    };
    // The fleet store's writes.
    readonly agents: Pick<MenuActions, `stopWatching` | `restore` | `archive`>;
    // The cards selected together with this one (the panes a Ctrl or Shift click opened), which the auto-approve row
    // marks with it.
    readonly selected: (agent: FleetAgent) => readonly FleetAgent[];
}

// The one menu's state: which card it was opened on, and the element that was pressed.
export const useCardMenu = (host: MenuHost) => {
    // The ContextMenu, through the template's `ref`.
    const cardMenu = ref<{ show: (event: Event) => void } | undefined>();
    const menuAgent = ref<FleetAgent>();
    // What the card pressed handed over of its own (CardPresses), bound to the element pressed, which a picker opens from.
    const menuPresses = ref<CardOwnPresses>();
    // The element pressed, whose own document the clipboard is asked of (clipboardOf), not this module's `navigator`.
    const menuAnchor = ref<Element>();
    const { canShip } = useTier();
    const { can } = useAccess();
    const { pressLand } = useAgentDrag();
    const { setAutoApprove } = useAgents();
    const act: MenuActions = {
        ...host.focus,
        ...host.agents,
        // The card's own Land now and Land again, which asks first on a phone as the card's button does.
        land: (agent, chosen) => void pressLand(agent, chosen, host.mobile.value),
        copySessionName: (branch) => copySessionName(branch, menuAnchor.value),
        openInSandbox,
        startFresh: (agent, kind) => void draftFreshSession(agent, kind),
        setAutoApprove: (ids, on) => pressAutoApprove(setAutoApprove, ids, on),
        stopAll: (agent) => pressStopFamily(agent),
        // The menu closes on the press, so the read goes through the ledger: the file arriving is the answer, a refusal a
        // receipt (as the agent page's own row does, AgentSessionMenu).
        exportTranscript: (agent) => {
            const at = isRemote(agent) ? agent.sandboxId : undefined;
            void startOperation(`${agentWork(agent.id, at)}/bundle`, {
                what: t(`agents.agentSessionMenu.bundleGathering`),
                done: (name) => t(`agents.agentSessionMenu.bundleSaved`, { name }),
                failed: t(`agents.agentSessionMenu.bundleFailed`),
                task: () => downloadBundle(agent.id, at),
            });
        },
        share: (agent) => void askConversationShare(agent.id, agent.title),
    };
    const ownPresses = (): CardPresses | undefined => {
        const presses = menuPresses.value;
        const react = presses?.react;
        const from = menuAnchor.value instanceof HTMLElement ? menuAnchor.value : undefined;
        return presses === undefined ? undefined : { rename: presses.rename, react: react === undefined ? undefined : () => react(from) };
    };
    const cardMenuItems = computed<MenuItem[]>(() => {
        const agent = menuAgent.value;
        if (agent === undefined) {
            return [];
        }
        const here = !isRemote(agent);
        const facts: MenuFacts = {
            mobile: host.mobile.value,
            here,
            canShip: canShip.value,
            href: () => host.focus.agentHref(agent),
            boxName: here || agent.sandboxId === undefined ? undefined : boxNameOf.value.get(agent.sandboxId),
            presses: ownPresses(),
            exportable: supportsRoute(BUNDLE_ROUTE) && can(BUNDLE_ROUTE),
            autoApprove: here && supportsRoute(AUTO_APPROVE_ROUTE) && can(AUTO_APPROVE_ROUTE) ? { selected: host.selected(agent) } : undefined,
        };
        return menuItemsFor(agent, facts, act);
    });
    // A card hands its own presses along (AgentCard's `menu`); a child's row opens the same menu with none.
    const openCardMenu = (agent: FleetAgent, event: MouseEvent, presses?: CardOwnPresses): void => {
        menuAgent.value = agent;
        menuPresses.value = presses;
        menuAnchor.value = event.currentTarget instanceof Element ? event.currentTarget : undefined;
        cardMenu.value?.show(menuEventAt(event));
    };
    return { cardMenu, cardMenuItems, openCardMenu };
};
