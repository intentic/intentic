import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { computed, ref, type Ref } from "vue";
import type { ChildRowsBoard } from "../../../models/fleet/board/childRows";
import { useBoardTrays } from "../../../models/fleet/board/boardTrays";
import { withoutSteps } from "../../../models/fleet/board/boardScope";
import { type ChildFold, foldChildren, steadyFold } from "../../../models/fleet/board/childFold";
import { useSubagentRoster } from "../../../models/fleet/subagentRoster";
import { useAgents } from "../../../models/fleet/useAgents";
import { agentSeed } from "../../../models/fleet/useAgents-actions";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import { runIdsInLedger, useWorkflowRuns } from "../../../models/fleet/useWorkflowRuns";
import { here, page } from "../../../lib/routes/links";
import { navigateInApp } from "../../../workbench/window/mainWindow";
import { useRouter } from "vue-router";
import { agentTabOf } from "../../../models/conversations/panel/useChat-reveal";
import { subagentOnScreen } from "../../../models/conversations/panel/subagentView";
import { summonChat } from "../../../models/conversations/run/summon";
import { openLinkedSubagent } from "../../../models/fleet/linkedSubagent";

// THE BOARD'S TRAYS, UNDER THE CHAT LIST'S CARDS. Every agent a chat's conversation started rides under that chat's card
// in the list, as it does under the card on the board: the conversations it spawned and the subagents its runtime ran
// in-process, in the same rows (ChildRows), dealt by the same fold (childFold), folds and groups and all. Read off the
// whole fleet, not the chats open in this window, since a child is its parent's whether or not its own chat was ever
// opened; and a child's own chat, when it is open, rides in its parent's tray rather than standing beside it as a card of
// its own (`ridesUnder`), for as long as the parent's card is in this list.
//
// A row's press shows the child here, in this window's chat: a spawned child's own conversation, or an in-process one's
// transcript in its parent's column (subagentView.ts).

export interface ChatTraysHost {
    // The chat in focus, which a tray keeps in sight inside a closed fold.
    readonly activeId: Readonly<Ref<string>>;
    // Whether a chat is on screen here: the focused one, or one holding a column.
    readonly showing: (id: string) => boolean;
    // Whether this window has the chat open, and the list's own press on an open one (its modifiers compose panes).
    readonly isOpen: (id: string) => boolean;
    readonly press: (event: MouseEvent, id: string) => void;
}

// The trays under the cards are not filtered: a card the search keeps keeps its tray. Finding a chat by what was said in it
// is Past chats' search.
const NO_FILTER = { active: ref(false), needle: ref(``), matchCase: ref(false), matches: (): boolean => true };

export const useChatTrays = (host: ChatTraysHost) => {
    const agents = useAgents();
    const { runs } = useWorkflowRuns();
    const roster = useSubagentRoster();
    const router = useRouter();
    const ledgerRunIds = computed(() => runIdsInLedger(runs.value));
    // The board's fold over the whole fleet, less the runs' steps, which ride in their run's row instead.
    const folded = computed<ChildFold>((previous) => steadyFold(previous, foldChildren(withoutSteps(agents.lanes.value, ledgerRunIds.value))));
    // What a tray keeps in sight inside a closed fold: the subagent this window shows, else the chat in focus.
    const ringed = computed(() => subagentOnScreen.value?.id ?? host.activeId.value);
    const trays = useBoardTrays({
        scope: {
            boardChildren: computed(() => folded.value.children),
            boardHosts: computed(() => folded.value.hosts),
            boardCalls: computed(() => folded.value.calls),
            ledgerRunIds,
        },
        archived: agents.archived,
        filter: NO_FILTER,
        roster,
        selected: ringed,
    });

    // A spawned child: its own chat, by the list's own press when it is open here, else opened as a look, swept once the
    // reader points elsewhere, as a board press opens it.
    const open = (child: FleetAgent, event?: MouseEvent): void => {
        if (event !== undefined && host.isOpen(child.id)) {
            host.press(event, child.id);
            return;
        }
        agents.show(child, `peek`);
    };
    // An in-process one: its transcript, in its parent's column.
    const openSubagent = (card: FleetAgent, subagent: SubagentSession): void => {
        // A task handed to another sandbox opens where it runs, in that sandbox.
        if (openLinkedSubagent(subagent)) {
            return;
        }
        summonChat({ kind: `subagent`, parent: agentTabOf(agentSeed(card)), id: subagent.id });
        agents.markSeen(card.id);
    };

    const board: ChildRowsBoard = {
        childrenOf: trays.childrenOf,
        subagentsOf: trays.subagentsOf,
        stateOf: trays.trayState,
        toggle: trays.toggleTray,
        // A spawned child's chat on screen, or the in-process one whose transcript this window shows.
        selected: (id) => subagentOnScreen.value?.id === id || host.showing(id),
        needle: NO_FILTER.needle,
        matchCase: NO_FILTER.matchCase,
        idMatchOf: () => undefined,
        open,
        openSubagent,
        // The child's page is the app's, reached in the window the app is in, never this one if it is the chat's own.
        review: (child) => navigateInApp(router, here(page.agent(child.id))),
        // Nothing moves between lanes here, so a row has no motion to join.
        setRowEl: () => {},
    };

    /**
     * Whether a chat rides in the tray of another chat in this list, rather than standing as a card of its own: only under a
     * parent that is open here, so no child rides under a card nobody can see.
     */
    const ridesUnder = (agent: FleetAgent | undefined): boolean => {
        if (agent === undefined) {
            return false;
        }
        const card = trays.cardOf(agent);
        return card !== agent && host.isOpen(card.id);
    };
    return { board, ridesUnder };
};
