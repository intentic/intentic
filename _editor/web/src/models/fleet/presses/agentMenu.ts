import { clipboardOf, foldRows, menuGroups, quickRow } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { FreshKind } from "@intentic/sandbox-contract/schemas/agent";
import type { S2sFollow } from "@intentic/sandbox-contract/schemas/s2s";
import { waitsForDone } from "@intentic/sandbox-contract/schemas/agent-people";
import type { MenuItem } from "primevue/menuitem";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { changesToRead } from "../../agent-status/agentStatus-attention";
import { awaitingUser, endingByHand, turnInFlight, unregistered, watching } from "../../agent-status/agentStatus-standing";
import { mayAssign, ownedBy } from "../../agent-status/ownership";
import { FRESH_ICONS } from "../freshKinds";
import { canScheduleFresh, canStartFresh, freshKindLabel, freshKindsOf } from "../freshSession";
import { conversationSettingsOf, type SettingsFacts, type SettingsRoute } from "./conversationSettings";
import { type LandChoice, offersReland } from "./landPress";
import { familyGoing } from "./familyStop";
import { goesBooked } from "./sendBooked";
import { offersUndo } from "./undoLanded";
import { canArchive, type FleetAgent } from "../useAgents-fleet";

// THE ONE MENU AN AGENT OFFERS, wherever it is drawn: the board card's right-click and ⋯ (features/agents/board/view/
// cardMenu.ts), the chat list row's (features/chat/tabs/useChatRowActions.ts) and the agent page's session menu
// (features/agents/board/session/AgentSessionMenu.vue). `agentMenuItems` builds every row in one order, so an agent can
// never offer one thing on the board and another in the chat beside it or on its page. What the context decides:
//
// - The rows around these that are the surface's own (`SurfaceRows`): the board's Open and its crossing to another box,
//   the chat's panes and tab closes.
// - The presses that open a field, a picker or a dialog only that surface draws (rename, react, hand over, discard,
//   close): a row is drawn only where its surface hands one over.
// - What the surface already draws itself (`landDrawn`, `nameDrawn`): the agent page's own Land press and name chip.
//
// Every other row is drawn on every surface, by the same rule about the agent and the reader.
//
// IT HOLDS WHAT IS DONE TO THE AGENT NOW (the kit's menuModel.ts), in the order it is reached for: the verbs every
// conversation has side by side on top, then opening its work, then what it has going, then what is started from it.
// What stays set for it (who is told, whether it asks, its accounts) and the debug bundle are in the dialog behind
// "Conversation settings" (conversationSettings.ts): sixteen rows on a working card came down to six under the strip on
// 2026-12-29, when the owner found the menu "too large, bloated and hard to use".
//
// Rows cut on 2026-12-19, each said in a place that answers it better: a drill-in verb beside Open chat ("Answer",
// "View error"), which opened the same chat; Refresh, on a page the daemon keeps live; Land automatically, which the
// composer's Land when done control is (composerMore.ts); Keep cache warm, which the chat's status bar and the card's
// corner hold; a spent allowance's or a memory hold's answer, which the chat asks in the same words (ChatContinueStrip,
// ChatHeldMessages).

// The routes rows are offered by, asked of the daemon and of the reader's access alike (`may`).
const TELL_ROUTE = `agents.tellWhenDone` as const;
const SEND_BOOKED_ROUTE = `agent.queueResume` as const;
export type MenuRoute =
    | SettingsRoute
    | typeof TELL_ROUTE
    | typeof SEND_BOOKED_ROUTE
    | `agent.run`
    | `agents.archive`
    | `agents.unarchive`
    | `agents.assign`;

/** A contact a chat here can follow, and the follow when this chat does (models/contacts/chats/follows.ts). */
export interface FollowableContact {
    readonly id: string;
    readonly name: string;
    readonly follow?: S2sFollow | undefined;
}

/** What a surface hands over for its menu's contacts row (models/contacts/chats/chatContacts.ts), and none where it draws none. */
export interface ChatContacts {
    readonly contacts: (agent: FleetAgent) => readonly FollowableContact[];
    // Has it hear every message of a contact, or stop.
    readonly follow: (agent: FleetAgent, contact: FollowableContact) => void;
}

/** What the menu is told about where it is drawn and who reads it. */
export interface AgentMenuFacts extends Omit<SettingsFacts, "may"> {
    // The reader is a maintainer, whom the daemon lets land (useTier.canShip).
    readonly canShip: boolean;
    // Whether the daemon serves a route and lets this reader through it (supportsRoute && useAccess.can).
    readonly may: (route: MenuRoute) => boolean;
    // More than the owner on this sandbox (useSandboxSharedAccess): only then is whose a session is a press worth a row.
    readonly shared?: boolean;
    // The surface draws Land itself (the agent page's header, its review's foot on a phone): no Land row.
    readonly landDrawn?: boolean;
    // A refused land the agent can clear turned the surface's press into its fix, so landing again is this menu's row.
    readonly landRetry?: boolean;
    // The surface shows the session's name with its own copy (the agent page's chip): no Copy row.
    readonly nameDrawn?: boolean;
    // The contacts whose every message can be said into this chat; none where there are none, or that is not the reader's to set.
    readonly contacts?: ChatContacts["contacts"] | undefined;
    // The agent's page, for View changes as a link (hoverable, Ctrl/Cmd-clickable into its own tab).
    readonly href?: (agent: FleetAgent) => string;
    // The turn is running, which a discard waits for (the worktree is in use).
    readonly streaming?: boolean;
}

/** What each row does. The shared ones every surface hands; the rest only where it draws what they open. */
export interface AgentMenuActions {
    readonly land: (agent: FleetAgent, chosen: LandChoice) => void;
    // Its landed work taken back out of the workspace, asked about first in the dialog every surface shares (undoLanded.ts).
    readonly undo: (agent: FleetAgent) => void;
    // A new chat that names this one as what it follows, its ask in the composer (followUp.ts).
    readonly followUp: (agent: FleetAgent) => void;
    // A new chat on the agent's work without its conversation, its ask in the composer (freshSession.ts).
    readonly startFresh: (agent: FleetAgent, kind: FreshKind) => void;
    readonly share: (agent: FleetAgent) => void;
    readonly copySessionName: (branch: string) => void;
    // What stays set for it, in the dialog that holds that (conversationSettings.ts), for the cards selected with it too.
    readonly settings: (agent: FleetAgent, selected: readonly FleetAgent[]) => void;
    readonly claim: (agent: FleetAgent) => void;
    // Told of its next ending, once, whatever else is running.
    readonly tellWhenDone: (agent: FleetAgent, on: boolean) => void;
    readonly follow?: ChatContacts["follow"] | undefined;
    // What is booked in it for later, sent now (sendBooked.ts).
    readonly sendBooked: (agent: FleetAgent) => void;
    // Its turn, its workflow runs and every agent below it, stopped together (familyStop.ts).
    readonly stopAll: (agent: FleetAgent) => void;
    readonly stopWatching: (id: string) => void;
    readonly restore: (ids: readonly string[]) => void;
    readonly archive: (ids: readonly string[]) => void;
    // The surface's own: the agent's page (the board's, the chat's; the page itself is it).
    readonly viewChanges?: (agent: FleetAgent) => void;
    // The surface's own field, picker and dialogs.
    readonly rename?: () => void;
    readonly react?: () => void;
    readonly handOver?: () => void;
    readonly discard?: () => void;
    // A card the sandbox never registered: this browser's tab, the board's.
    readonly close?: (agent: FleetAgent) => void;
}

/** Rows that are the surface's own, in the places it may put them. */
export interface SurfaceRows {
    // Leading the rows: how the surface opens the agent (the board's Open chat, the chat's Keep open).
    readonly lead?: readonly MenuItem[];
    // Where the surface places the agent (the board's crossing to another box, the chat's columns).
    readonly place?: readonly MenuItem[];
    // Ending the strip, past filing it away (the chat's Close).
    readonly close?: readonly MenuItem[];
    // Closing the menu (the chat's other tab closes).
    readonly tail?: readonly MenuItem[];
    // The chord a surface binds its own Archive to, taught on the row; its Rename's.
    readonly archiveShortcut?: string;
    readonly renameShortcut?: string;
}

// The session's own name: for an isolated agent this is its conversation id, which every handle-taker (the CLI, Quick
// Open, the worktree path) resolves; `agent/` is git's word for it, not the session's.
const BRANCH_PREFIX = `agent/`;
export const bareBranch = (branch: string): string => (branch.startsWith(BRANCH_PREFIX) ? branch.slice(BRANCH_PREFIX.length) : branch);

/** Copies the bare session name through the document `from` sits in (clipboardOf), quietly where the clipboard refuses. */
export const copySessionName = async (branch: string, from: Element | undefined): Promise<void> => {
    try {
        await clipboardOf(from).writeText(bareBranch(branch));
    } catch {
        // the clipboard is refused in an insecure context, and the name is still on the card to read.
    }
};

// The agent's page, as "View changes" with the diff icon wherever it is offered, and only with something on it
// (changesToRead). No drill-in verb beside Open chat: "Answer" and "View error" opened that same chat (2026-12-19).
const viewRows = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions): MenuItem[] => {
    const view = act.viewChanges;
    return view === undefined || !changesToRead(agent)
        ? []
        : [{ label: t(`agents.agentStatus.viewChanges`), icon: `diff`, url: facts.href?.(agent), command: () => view(agent) }];
};

// Land now, or Land again where landed work left the workspace: a maintainer's press, never on work filed away. Land
// again replaces Land now rather than joining it, since a plain land would leave the discarded part missing. Where the
// surface draws Land itself, only a land its own press stood down for: Land again, or a retry after a refusal.
const landRows = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions): MenuItem[] => {
    if (!facts.canShip || agent.archivedAt !== undefined) {
        return [];
    }
    const words = useVocabulary().value;
    if (offersReland(agent)) {
        return [{ label: words.landAgain, icon: `undo`, disabled: agent.status === `landing`, command: () => act.land(agent, `reland`) }];
    }
    if (facts.landRetry === true) {
        return [{ label: t(`agents.agentSessionMenu.tryLandAgain`), hint: t(`agents.agentSessionMenu.landsIfConflictsGone`), icon: `check`, command: () => act.land(agent, `land`) }];
    }
    if (facts.landDrawn === true) {
        return [];
    }
    const land = { label: words.land, icon: `check`, command: () => act.land(agent, `land`) };
    // Its next turn lands it, so no surface asks for the press; here it is offered to a reader who wants it in now.
    return agent.landsWithNextTurn === true ? [{ ...land, hint: words.landsWithNextTurn }] : agent.status === `ready` ? [land] : [];
};

// Landed work taken back out, a maintainer's press as the land was. Beside Land again on a card some of whose updates are
// undone already, since the rest can go too.
const undoRows = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions): MenuItem[] =>
    facts.canShip && offersUndo(agent) ? [{ label: t(`agents.undoLanded.menu`), icon: `undo`, command: () => act.undo(agent) }] : [];

// The next request on the same subject, in a chat of its own. Beside the fresh session rather than among its kinds: those
// need work with a copy here, and what is followed up is as often landed, filed away or made on another machine.
const followRows = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions): MenuItem[] =>
    !facts.here || facts.computer === true || unregistered(agent.status) || !facts.may(`agent.run`)
        ? []
        : [{ label: t(`agents.agentSessionMenu.followUp`), icon: `arrow-right`, command: () => act.followUp(agent) }];

// A second look at the agent's work by a session that never read how it was made: one row, opening onto each kind there
// is (a code review, a test pass, the reader's own ask, any added later), none of them first or required. Its work must
// be here to cut a copy from. On work whose turn is still live, a check is booked for that turn's end and says so.
const freshRows = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions): MenuItem[] =>
    !facts.here || !facts.may(`agent.run`) || (!canStartFresh(agent) && !canScheduleFresh(agent))
        ? []
        : [
              {
                  label: t(`agents.freshSession.menuFresh`),
                  icon: `link`,
                  items: freshKindsOf(agent).map((kind) => ({
                      label: freshKindLabel(agent, kind),
                      icon: FRESH_ICONS[kind],
                      command: () => act.startFresh(agent, kind),
                  })),
              },
          ];

// The verbs every conversation has, side by side on top: its name (renamed where the surface hands its field), a mark on
// it, Share for a person to read, the bare name (`sleek-arrow-uzgj`) `agents show`, Quick Open and the worktree path take,
// and filing it away or bringing it back. A card the sandbox never registered has no record to share; another sandbox's
// card shares there, where its page opens.
const stripPresses = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions, own: SurfaceRows): MenuItem[] => {
    const { rename, react } = act;
    const { branch } = agent;
    return [
        ...(rename === undefined ? [] : [{ label: t(`ui.action.rename`), icon: `pencil`, shortcut: own.renameShortcut, command: () => rename() }]),
        ...(react === undefined ? [] : [{ label: t(`agents.agentReactions.react`), icon: `face-smile`, command: () => react() }]),
        ...(!unregistered(agent.status) && facts.here && facts.computer !== true
            ? [{ label: t(`shared.share`), icon: `share`, command: () => act.share(agent) }]
            : []),
        ...(branch === undefined || facts.nameDrawn === true
            ? []
            : [{ label: t(`agents.agentSessionMenu.copyName`), icon: `copy`, command: () => act.copySessionName(branch) }]),
        ...filingPresses(agent, facts, act, own),
        ...(own.close ?? []),
    ];
};

// The one chat they are waiting for among many: rung for its next ending, which the sandbox would gather with the others'.
// Offered while there is an ending to come, and kept while asked for so it can be taken back.
const tellRows = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions): MenuItem[] => {
    const { me } = facts;
    if (me === undefined || !facts.here || agent.archivedAt !== undefined || unregistered(agent.status) || !facts.may(TELL_ROUTE)) {
        return [];
    }
    const asked = waitsForDone(agent, me);
    const goes = turnInFlight(agent) || awaitingUser(agent) || familyGoing(agent) || watching(agent);
    return asked || goes ? [{ label: t(`agents.agentSessionMenu.tellWhenDone`), icon: `bell`, checked: asked, command: () => act.tellWhenDone(agent, !asked) }] : [];
};

// Whose the session is, only on a sandbox somebody else is on (`shared`): one of claim or take over, then hand over where
// the surface draws its dialog. None for a session that is the reader's own to keep, or that they may not touch.
const ownerRows = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions): MenuItem[] => {
    const { me } = facts;
    if (facts.shared !== true || me === undefined || !facts.here || unregistered(agent.status) || !facts.may(`agents.assign`)) {
        return [];
    }
    const { owner } = agent;
    if (!mayAssign(owner, me, facts.canShip)) {
        return [];
    }
    const { handOver } = act;
    const mine = ownedBy(agent, me);
    return foldRows({ label: t(`agents.ownerMark.owner`), icon: `user` }, [
        ...(owner === undefined ? [{ label: t(`agents.agentSessionMenu.claim`), icon: `user`, command: () => act.claim(agent) }] : []),
        ...(owner !== undefined && !mine
            ? [
                  {
                      label: t(`agents.agentSessionMenu.takeOver`),
                      hint: t(`agents.agentSessionMenu.takeOverHint`, { name: owner.name ?? owner.email }),
                      icon: `user`,
                      command: () => act.claim(agent),
                  },
              ]
            : []),
        ...(handOver === undefined ? [] : [{ label: t(`agents.agentSessionMenu.handOver`), icon: `users`, command: () => handOver() }]),
    ]);
};

// What would go on without the reader: Send now where a message or a Continue is booked for later (the card's own press,
// here for a card too small to draw it, and for the chat list and the page); Stop everything while something below the card is at work or will start
// (familyStop.ts), and Stop watching in its verb+count form ("Stop watching (3)") a card has no room for beside its own
// truncating note, one row however many are armed, since the daemon disarms them together.
const goingRows = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions): MenuItem[] => {
    if (!facts.here) {
        return [];
    }
    const armed = agent.watches?.length ?? 0;
    return [
        ...(goesBooked(agent) && facts.may(SEND_BOOKED_ROUTE)
            ? [{ label: t(`chat.chatQueue.sendNow`), icon: `send`, command: () => act.sendBooked(agent) }]
            : []),
        ...(agent.archivedAt === undefined && familyGoing(agent)
            ? [{ label: t(`agents.cardMenu.stopAll`), hint: t(`agents.cardMenu.stopAllHint`), icon: `stop`, command: () => act.stopAll(agent) }]
            : []),
        ...(watching(agent)
            ? [
                  {
                      label: armed === 1 ? t(`agents.words.stopWatching`) : t(`agents.cardMenu.stopWatchingCount`, { count: armed }),
                      icon: `eye`,
                      command: () => act.stopWatching(agent.id),
                  },
              ]
            : []),
    ];
};

// The contacts whose messages it hears and works on (2026-12-31), one row opening onto all of them: a press has it follow
// one, another ends it. The same is set from the contact's side, where what it is to do with them is written.
const contactRows = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions): MenuItem[] => {
    const { follow } = act;
    if (follow === undefined || !facts.here || facts.computer === true || agent.archivedAt !== undefined || unregistered(agent.status)) {
        return [];
    }
    const contacts = facts.contacts?.(agent) ?? [];
    return foldRows(
        { label: t(`agents.agentSessionMenu.contacts`), icon: `users` },
        contacts.map((contact) => ({ label: contact.name, checked: contact.follow !== undefined, command: () => follow(agent, contact) })),
        1,
    );
};

// What stays set for it, one row leading to all of it; none where nothing of it is this reader's to set.
const settingsRows = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions): MenuItem[] =>
    conversationSettingsOf(agent, facts) === undefined
        ? []
        : [{ label: t(`agents.conversationSettings.open`), icon: `sliders-h`, command: () => act.settings(agent, facts.selected ?? []) }];

// Filing away and restoring write through the active box's fleet store, so only its agents get them; closing a
// never-registered card is the board's tab.
const filingPresses = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions, own: SurfaceRows): MenuItem[] => {
    const { close } = act;
    const closing = close !== undefined && unregistered(agent.status) ? [{ label: t(`ui.action.close`), icon: `times`, command: () => close(agent) }] : [];
    if (!facts.here) {
        return closing;
    }
    if (agent.archivedAt !== undefined) {
        return facts.may(`agents.unarchive`) ? [{ label: t(`ui.action.restore`), icon: `history`, command: () => act.restore([agent.id]) }] : [];
    }
    return [
        ...(canArchive(agent) && facts.may(`agents.archive`)
            ? [{ label: t(`agents.agentsView.archive`), icon: `archive`, shortcut: own.archiveShortcut, command: () => act.archive([agent.id]) }]
            : []),
        ...closing,
    ];
};

// Discarding is the page's, behind its own confirm, never while its turn runs; it stands alone at the foot, away from the
// presses that can be taken back.
const discardRows = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions): MenuItem[] => {
    const { discard } = act;
    return facts.here && agent.archivedAt === undefined && discard !== undefined && facts.canShip && (facts.streaming !== true || endingByHand(agent))
        ? [{ label: t(`ui.action.discard`), hint: t(`agents.agentSessionMenu.dropsAgentsBranchWorktree`), icon: `trash`, danger: true, command: () => discard() }]
        : [];
};

/** Every row the agent offers on this surface, in the one order, with the surface's own rows in their places. */
export const agentMenuItems = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions, own: SurfaceRows = {}): MenuItem[] =>
    menuGroups(
        quickRow(stripPresses(agent, facts, act, own)),
        [...(own.lead ?? []), ...viewRows(agent, facts, act), ...landRows(agent, facts, act), ...undoRows(agent, facts, act)],
        [...goingRows(agent, facts, act), ...tellRows(agent, facts, act)],
        [...followRows(agent, facts, act), ...freshRows(agent, facts, act), ...(own.place ?? []), ...ownerRows(agent, facts, act), ...contactRows(agent, facts, act), ...settingsRows(agent, facts, act)],
        own.tail ?? [],
        discardRows(agent, facts, act),
    );
