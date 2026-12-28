import { clipboardOf } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { FreshKind } from "@intentic/sandbox-contract/schemas/agent";
import { notifyLevelOf, tookPart, waitsForDone } from "@intentic/sandbox-contract/schemas/agent-people";
import type { NotifyLevel } from "@intentic/sandbox-contract/schemas/agents";
import type { MenuItem } from "primevue/menuitem";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { startOperation } from "../../../workbench/operations/operations";
import { agentWork } from "../agentActions";
import { changesToRead } from "../../agent-status/agentStatus-attention";
import { awaitingUser, endingByHand, turnInFlight, unregistered, watching } from "../../agent-status/agentStatus-standing";
import { mayAssign, ownedBy } from "../../agent-status/ownership";
import { FRESH_ICONS } from "../freshKinds";
import { canScheduleFresh, canStartFresh, freshKindLabel, freshKindsOf } from "../freshSession";
import { type LandChoice, offersReland } from "./landPress";
import { familyGoing } from "./familyStop";
import { goesBooked } from "./sendBooked";
import { canArchive, type FleetAgent } from "../useAgents-fleet";

// THE ONE MENU AN AGENT OFFERS, wherever it is drawn: the board card's right-click and ⋯ (features/agents/board/view/
// cardMenu.ts), the chat list row's (features/chat/tabs/useChatRowActions.ts) and the agent page's session menu
// (features/agents/board/session/AgentSessionMenu.vue). `agentMenuItems` builds every row in one order, so an agent can
// never offer one thing on the board and another in the chat beside it or on its page. What the context decides:
//
// - The rows around these that are the surface's own (`SurfaceRows`): the board's Open and its crossing to another box,
//   the chat's panes, tab closes and window.
// - The presses that open a field, a picker or a dialog only that surface draws (rename, react, hand over, discard,
//   close): a row is drawn only where its surface hands one over.
// - What the surface already draws itself (`landDrawn`, `nameDrawn`): the agent page's own Land press and name chip.
//
// Every other row is drawn on every surface, by the same rule about the agent and the reader.
//
// Rows cut on 2026-12-19, each said in a place that answers it better: a drill-in verb beside Open chat ("Answer",
// "View error"), which opened the same chat; Refresh, on a page the daemon keeps live; Land automatically, which the
// composer's Land when done control is (composerMore.ts); Keep cache warm, which the chat's status bar and the card's
// corner hold; a spent allowance's or a memory hold's answer, which the chat asks in the same words (ChatContinueStrip,
// ChatHeldMessages).

// The routes rows are offered by, asked of the daemon and of the reader's access alike (`may`).
const AUTO_APPROVE_ROUTE = `agents.autoApprove` as const;
const PROCEED_ROUTE = `agents.proceed` as const;
const AVOID_ACCOUNT_ROUTE = `agents.avoidAccount` as const;
const NOTIFY_ROUTE = `agents.notify` as const;
const TELL_ROUTE = `agents.tellWhenDone` as const;
const SEND_BOOKED_ROUTE = `agent.queueResume` as const;
const BUNDLE_ROUTE = `GET /fleet/{handle}/bundle` as const;
export type MenuRoute =
    | typeof AUTO_APPROVE_ROUTE
    | typeof PROCEED_ROUTE
    | typeof AVOID_ACCOUNT_ROUTE
    | typeof NOTIFY_ROUTE
    | typeof TELL_ROUTE
    | typeof BUNDLE_ROUTE
    | typeof SEND_BOOKED_ROUTE
    | `agent.run`
    | `agents.archive`
    | `agents.unarchive`
    | `agents.assign`;

/** An AI account as the menu names it. */
export interface MenuAccount {
    readonly key: string;
    readonly label: string;
}

/** What the menu is told about where it is drawn and who reads it. */
export interface AgentMenuFacts {
    // The agent is this sandbox's, so writes through the active daemon's roster reach it.
    readonly here: boolean;
    // The reader is a maintainer, whom the daemon lets land (useTier.canShip).
    readonly canShip: boolean;
    // Whether the daemon serves a route and lets this reader through it (supportsRoute && useAccess.can).
    readonly may: (route: MenuRoute) => boolean;
    // The signed-in reader's address, for whose the session is and what of it reaches them.
    readonly me?: string | undefined;
    // More than the owner on this sandbox (useSandboxSharedAccess): only then is whose a session is a press worth a row.
    readonly shared?: boolean;
    // The sandbox's own answer to whether a turn goes ahead without asking (the guardrails' `agents.questions`).
    readonly proceedsByDefault?: boolean;
    // The AI accounts the agent's turns choose between (menuAccounts.ts), each under the key its list names it by.
    readonly accounts?: (agent: FleetAgent) => readonly MenuAccount[];
    // The cards selected together with this one (the panes a Ctrl or Shift click opened), which its auto-approve row marks.
    readonly selected?: readonly FleetAgent[];
    // The surface draws Land itself (the agent page's header, its review's foot on a phone): no Land row.
    readonly landDrawn?: boolean;
    // A refused land the agent can clear turned the surface's press into its fix, so landing again is this menu's row.
    readonly landRetry?: boolean;
    // The surface shows the session's name with its own copy (the agent page's chip): no Copy row.
    readonly nameDrawn?: boolean;
    // The agent's page, for View changes as a link (hoverable, Ctrl/Cmd-clickable into its own tab).
    readonly href?: (agent: FleetAgent) => string;
    // The turn is running, which a discard waits for (the worktree is in use).
    readonly streaming?: boolean;
    // An agent on this computer itself, outside every sandbox: nothing publishes its chat, so there is no Share, and it has
    // no hard rules or subagents of a sandbox's for auto-approve to speak of.
    readonly computer?: boolean;
}

/** What each row does. The shared ones every surface hands; the rest only where it draws what they open. */
export interface AgentMenuActions {
    readonly land: (agent: FleetAgent, chosen: LandChoice) => void;
    // A new chat on the agent's work without its conversation, its ask in the composer (freshSession.ts).
    readonly startFresh: (agent: FleetAgent, kind: FreshKind) => void;
    readonly share: (agent: FleetAgent) => void;
    readonly copySessionName: (branch: string) => void;
    readonly exportBundle: (agent: FleetAgent) => void;
    readonly claim: (agent: FleetAgent) => void;
    readonly notify: (agent: FleetAgent, level: NotifyLevel | null) => void;
    // Told of its next ending, once, whatever else is running.
    readonly tellWhenDone: (agent: FleetAgent, on: boolean) => void;
    // What is booked in it for later, sent now (sendBooked.ts).
    readonly sendBooked: (agent: FleetAgent) => void;
    // Its turn, its workflow runs and every agent below it, stopped together (familyStop.ts).
    readonly stopAll: (agent: FleetAgent) => void;
    readonly stopWatching: (id: string) => void;
    readonly setProceed: (agent: FleetAgent, answer: boolean | null) => void;
    // Keeps the agent, and what it starts, off one AI account, or lets it back on.
    readonly avoidAccount: (agent: FleetAgent, account: string, avoid: boolean) => void;
    // Puts the auto-approve mark on, or takes it off, these conversations at once.
    readonly setAutoApprove: (ids: readonly string[], on: boolean) => void;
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

/** Rows that are the surface's own, in the four places it may put them. */
export interface SurfaceRows {
    // Leading the menu: how the surface opens the agent (the board's Open chat, the chat's Keep open).
    readonly lead?: readonly MenuItem[];
    // Where the surface places the agent (the board's crossing to another box, the chat's columns).
    readonly place?: readonly MenuItem[];
    // Ahead of filing it away (the chat's Close).
    readonly close?: readonly MenuItem[];
    // Closing the menu (the chat's tab closes and its window).
    readonly tail?: readonly (readonly MenuItem[])[];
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

// The conversation itself: its name (renamed where the surface hands its field), a mark on it, Share for a person to
// read, the bare name (`sleek-arrow-uzgj`) `agents show`, Quick Open and the worktree path take, and the debug bundle,
// named apart from Share so the two are never taken for one another (2026-12-15). A card the sandbox never registered has
// no record to give; another sandbox's card shares there, where its page opens.
const conversationRows = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions, own: SurfaceRows): MenuItem[] => {
    const { rename, react } = act;
    const { branch } = agent;
    const recorded = !unregistered(agent.status);
    return [
        ...(rename === undefined ? [] : [{ label: t(`ui.action.rename`), icon: `pencil`, shortcut: own.renameShortcut, command: () => rename() }]),
        ...(react === undefined ? [] : [{ label: t(`agents.agentReactions.addReaction`), icon: `face-smile`, command: () => react() }]),
        ...(recorded && facts.here && facts.computer !== true ? [{ label: t(`chat.chatTabList.share`), icon: `share`, command: () => act.share(agent) }] : []),
        ...(branch === undefined || facts.nameDrawn === true
            ? []
            : [{ label: t(`agents.agentsView.copySessionName`), icon: `code`, command: () => act.copySessionName(branch) }]),
        ...(recorded && facts.may(BUNDLE_ROUTE) ? [{ label: t(`agents.agentSessionMenu.bundle`), icon: `download`, command: () => act.exportBundle(agent) }] : []),
    ];
};

// What of this session reaches the reader: one row opening onto the three answers, the current one checked. Choosing the
// default (everything for a session they took part in, nothing for one they did not) clears the answer rather than
// freezing a copy of it. Only for a signed-in reader of a session this daemon keeps.
const NOTIFY_CHOICES: readonly { readonly level: NotifyLevel; readonly label: string }[] = [
    { level: `all`, label: `agents.agentSessionMenu.notifyAll` },
    { level: `asks`, label: `agents.agentSessionMenu.notifyAsks` },
    { level: `none`, label: `agents.agentSessionMenu.notifyNone` },
];
const notifyRows = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions): MenuItem[] => {
    const { me } = facts;
    if (me === undefined || !facts.here || unregistered(agent.status) || !facts.may(NOTIFY_ROUTE)) {
        return [];
    }
    const current = notifyLevelOf(agent, me);
    const fallback: NotifyLevel = tookPart(agent, me) ? `all` : `none`;
    return [
        {
            label: t(`agents.agentSessionMenu.notifyLabel`),
            icon: current === `none` ? `volume-off` : `volume-up`,
            items: NOTIFY_CHOICES.map(({ level, label }) => ({
                label: t(label),
                checked: current === level,
                command: () => {
                    if (level !== current) {
                        act.notify(agent, level === fallback ? null : level);
                    }
                },
            })),
        },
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
    return [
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
    ];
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

// Which of its provider's accounts the agent and its subagents may run on, each checked while it may; only where there is
// a choice to make, or one already made.
const accountRows = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions): MenuItem[] => {
    const accounts = facts.accounts?.(agent) ?? [];
    const kept = agent.avoidAccounts ?? [];
    if (!facts.here || agent.archivedAt !== undefined || unregistered(agent.status) || !facts.may(AVOID_ACCOUNT_ROUTE) || (accounts.length < 2 && kept.length === 0)) {
        return [];
    }
    return [
        {
            label: t(`agents.agentSessionMenu.accountsLabel`),
            icon: `key`,
            items: accounts.map(({ key, label }) => {
                const avoided = kept.includes(key);
                return { label, checked: !avoided, command: () => act.avoidAccount(agent, key, !avoided) };
            }),
        },
    ];
};

// HOW IT ASKS, the two answers kept together in one place: whether its turns go ahead on their own recommendation instead
// of stopping for a go-ahead (`proceedWithoutAsking`, else the sandbox's), and the auto-approve mark (sandbox-contract
// schemas/auto-approve.ts). Choosing the sandbox's own answer clears the session's. The mark goes the way the card pressed
// says, on this card and every card selected with it, so several sessions are marked in one press.
const askingRows = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions): MenuItem[] => {
    if (!facts.here || agent.archivedAt !== undefined || unregistered(agent.status)) {
        return [];
    }
    const sandboxProceeds = facts.proceedsByDefault === true;
    const proceeds = agent.proceedWithoutAsking ?? sandboxProceeds;
    // The sandbox's answer is the guardrails' (`agents.questions`); this row sets one conversation apart from it, and says
    // which of the two the conversation follows now.
    const proceedHint =
        agent.proceedWithoutAsking === undefined ? t(`agents.agentSessionMenu.proceedFollows`) : t(`agents.agentSessionMenu.proceedApart`);
    const proceed: MenuItem[] = facts.may(PROCEED_ROUTE)
        ? [
              {
                  label: proceeds ? t(`agents.agentSessionMenu.askBeforeGoingAhead`) : t(`agents.agentSessionMenu.proceedWithoutAsking`),
                  hint: proceedHint,
                  icon: proceeds ? `pause` : `play`,
                  command: () => act.setProceed(agent, !proceeds === sandboxProceeds ? null : !proceeds),
              },
          ]
        : [];
    if (!facts.may(AUTO_APPROVE_ROUTE)) {
        return proceed;
    }
    const selected = facts.selected ?? [];
    const together = selected.length > 1 && selected.some((card) => card.id === agent.id) ? selected : [agent];
    const on = agent.autoApprove !== `own`;
    const ids = together.map((card) => card.id);
    return [...proceed, { label: autoApproveLabel(on, ids.length), hint: autoApproveHint(agent, on, facts.computer === true), icon: on ? `bolt` : `shield`, command: () => act.setAutoApprove(ids, on) }];
};

/** The auto-approve press from a menu, which closes on it: the card's mark moving is the answer, a refusal a receipt. */
export const pressAutoApprove = (write: (ids: readonly string[], on: boolean) => Promise<void>, ids: readonly string[], on: boolean): void => {
    void startOperation(`${agentWork(ids[0] ?? ``)}/auto-approve`, {
        what: t(`agents.autoApprove.label`),
        quiet: true,
        failed: t(`agents.autoApprove.failed`),
        task: () => write(ids, on),
    });
};

// The row's words: which way it goes, and how many cards it takes along.
const autoApproveLabel = (on: boolean, count: number): string => {
    if (count > 1) {
        return on ? t(`agents.autoApprove.markSelected`, { count }) : t(`agents.autoApprove.unmarkSelected`, { count });
    }
    return on ? t(`agents.autoApprove.mark`) : t(`agents.autoApprove.unmark`);
};

// What the press changes, and for a card that already follows its parent's mark, that it does.
const autoApproveHint = (agent: FleetAgent, on: boolean, computer: boolean): string => {
    if (!on) {
        return t(`agents.autoApprove.unmarkHint`);
    }
    if (computer) {
        return t(`agents.autoApprove.markHintComputer`);
    }
    return agent.autoApprove === `inherited` ? t(`agents.autoApprove.inheritedHint`) : t(`agents.autoApprove.markHint`);
};

// Filing away and restoring write through the active box's fleet store, so only its agents get them; closing a
// never-registered card is the board's tab; discarding is the page's, behind its own confirm, never while its turn runs.
const filingRows = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions, own: SurfaceRows): MenuItem[] => {
    const { close, discard } = act;
    const closeRow = close !== undefined && unregistered(agent.status) ? [{ label: t(`ui.action.close`), icon: `times`, command: () => close(agent) }] : [];
    if (!facts.here) {
        return closeRow;
    }
    if (agent.archivedAt !== undefined) {
        return facts.may(`agents.unarchive`) ? [{ label: t(`ui.action.restore`), icon: `history`, command: () => act.restore([agent.id]) }] : [];
    }
    return [
        ...(canArchive(agent) && facts.may(`agents.archive`)
            ? [{ label: t(`agents.agentsView.archive`), icon: `archive`, shortcut: own.archiveShortcut, command: () => act.archive([agent.id]) }]
            : []),
        ...closeRow,
        ...(discard !== undefined && facts.canShip && (facts.streaming !== true || endingByHand(agent))
            ? [{ label: t(`ui.action.discard`), hint: t(`agents.agentSessionMenu.dropsAgentsBranchWorktree`), icon: `trash`, danger: true, command: () => discard() }]
            : []),
    ];
};

// Groups rather than a flat list with inline separators: almost every row is conditional, and a separator written inline
// would draw a line under a group that turned out empty.
export const joinGroups = (groups: readonly (readonly MenuItem[])[]): MenuItem[] => {
    const items: MenuItem[] = [];
    for (const group of groups.filter((candidate) => candidate.length > 0)) {
        if (items.length > 0) {
            items.push({ separator: true });
        }
        items.push(...group);
    }
    return items;
};

/** Every row the agent offers on this surface, in the one order, with the surface's own rows in their places. */
export const agentMenuItems = (agent: FleetAgent, facts: AgentMenuFacts, act: AgentMenuActions, own: SurfaceRows = {}): MenuItem[] =>
    joinGroups([
        [...(own.lead ?? []), ...viewRows(agent, facts, act), ...landRows(agent, facts, act)],
        freshRows(agent, facts, act),
        conversationRows(agent, facts, act, own),
        [...ownerRows(agent, facts, act), ...tellRows(agent, facts, act), ...notifyRows(agent, facts, act)],
        goingRows(agent, facts, act),
        [...accountRows(agent, facts, act), ...askingRows(agent, facts, act)],
        own.place ?? [],
        [...(own.close ?? []), ...filingRows(agent, facts, act, own)],
        ...(own.tail ?? []),
    ]);
