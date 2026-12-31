import { t } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, type Ref, ref } from "vue";
import { unregistered } from "../../../../models/agent-status/agentStatus-standing";
import { type AgentMenuActions, type AgentMenuFacts, agentMenuItems } from "../../../../models/fleet/presses/agentMenu";
import { useChatContacts } from "../../../../models/contacts/chats/chatContacts";
import { useAgentMenu } from "../../../../models/fleet/presses/useAgentMenu";
import { boxNameOf, isRemote, openInSandbox } from "../../../../models/fleet/fleetScope";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { useAgentDrag } from "../useAgentDrag";

// One menu for every card (forty cards cost one node, and only one is ever open), since a card's surface is otherwise
// all press and drag. Its rows are the one agent menu (models/fleet/presses/agentMenu.ts), which the chat list and the
// agent page draw too; this file adds only the board's own around them: Open, and the crossing to another box.

// What the menu is told about a card beyond what every agent menu is.
interface MenuFacts extends AgentMenuFacts {
    // A phone leaves the review to the card's own tap.
    readonly mobile: boolean;
    // Another sandbox's name, for the row that crosses to it.
    readonly boxName: string | undefined;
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

// What each row does: every agent menu's presses, and the board's own.
interface MenuActions extends Omit<AgentMenuActions, `rename` | `react` | `viewChanges` | `close`> {
    readonly focusAgent: (agent: FleetAgent) => void;
    readonly reviewAgent: (agent: FleetAgent) => void;
    readonly closeAgent: (agent: FleetAgent) => void;
    readonly openInSandbox: (sandboxId: string, agentId: string) => void;
}

const menuItemsFor = (agent: FleetAgent, facts: MenuFacts, act: MenuActions): MenuItem[] => {
    const { sandboxId } = agent;
    // The chat, here; another box's card opens its page, which is where the crossing lives (useCardFocus.focusAgent).
    const open: MenuItem = facts.here
        ? { label: t(`agents.agentStatus.openChat`), icon: `comments`, command: () => act.focusAgent(agent) }
        : { label: t(`ui.action.open`), icon: `arrow-right`, command: () => act.focusAgent(agent) };
    // The one press here costing the whole shell, so it names where it goes; it reaches what a remote card's menu drops.
    const cross: MenuItem[] =
        facts.here || sandboxId === undefined
            ? []
            : [
                  {
                      label: facts.boxName === undefined ? t(`agents.cardMenu.openInItsSandbox`) : t(`agents.cardMenu.openIn`, { name: facts.boxName }),
                      icon: `arrow-right`,
                      command: () => act.openInSandbox(sandboxId, agent.id),
                  },
              ];
    return agentMenuItems(
        agent,
        facts,
        {
            ...act,
            ...facts.presses,
            viewChanges: facts.mobile ? undefined : act.reviewAgent,
            // Closing a never-registered card is just this browser's tab, the board's own.
            close: unregistered(agent.status) ? act.closeAgent : undefined,
        },
        { lead: [open], place: cross },
    );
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
    readonly focus: Pick<MenuActions, `focusAgent` | `reviewAgent` | `closeAgent`> & {
        readonly agentHref: (agent: FleetAgent) => string;
    };
    // The fleet store's writes.
    readonly agents: Pick<MenuActions, `stopWatching` | `restore` | `archive`>;
    // The cards selected together with this one (the panes a Ctrl or Shift click opened), whose settings
    // open together with its own.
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
    const shared = useAgentMenu(() => menuAnchor.value, useChatContacts());
    const { pressLand } = useAgentDrag();
    const act: MenuActions = {
        ...shared.act,
        ...host.focus,
        ...host.agents,
        // The card's own Land now and Land again, which asks first on a phone as the card's button does.
        land: (agent, chosen) => void pressLand(agent, chosen, host.mobile.value),
        openInSandbox,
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
            ...shared.facts.value,
            mobile: host.mobile.value,
            here,
            href: host.focus.agentHref,
            boxName: here || agent.sandboxId === undefined ? undefined : boxNameOf.value.get(agent.sandboxId),
            presses: ownPresses(),
            selected: host.selected(agent),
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
