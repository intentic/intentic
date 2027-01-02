import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import type { WorkflowRun } from "@intentic/sandbox-contract/schemas/workflows";
import { endTurn, turnPressed } from "@intentic/ui/motion";
import { computed, onScopeDispose, ref, type Ref, watch } from "vue";
import type { LocationQuery, Router } from "vue-router";
import { clickIntent, rangeSelect } from "../../../../lib/multiSelect";
import { afterPaint } from "../../../../lib/afterPaint";
import { uuid } from "../../../../lib/uuid";
import { lookedFor } from "../../../../models/conversations/panel/lookedFor";
import { showChat } from "../../../../models/conversations/panel/chatPanelLayout";
import { focusComposer } from "../../../../models/conversations/tabs/useChat-tabs";
import { agentTabOf } from "../../../../models/conversations/panel/useChat-reveal";
import { showingRunGraph } from "../../../../models/conversations/run/chatRun";
import { traceFocus } from "../../../../models/conversations/run/focusTrace";
import type { Summons } from "../../../../models/conversations/run/summon";
import type { Strip } from "../../../../models/conversations/tabs/tabFacts";
import { drillTarget } from "../../../../models/agent-status/agentStatus-attention";
import { isRemote } from "../../../../models/fleet/fleetScope";
import { agentSeed } from "../../../../models/fleet/useAgents-actions";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import type { ViewEvent } from "./boardView";
import { openLinkedSubagent } from "../../../../models/fleet/linkedSubagent";
import { here, page } from "../../../../lib/routes/links";

// Which card the board points at and what a press on one does: the ring follows the chat's own selection unless a link
// just focused a card, a click opens the chat as a look rather than navigating, a modified click composes panes, and a
// link uncovers its card. Every gesture is a summons, since the panel it composes may be another window's.
// A click must put the chat's turns on screen: a chat folded into its bookmark on the window's edge comes back out of it
// (showChat).
// A double-click on a card opens its page where that page has something to read (AgentCard.openPage), on every lane alike,
// and otherwise goes into its chat for real (enterAgent): it never does nothing.

// The keys that turn a click on a card into a pane gesture.
type PaneKeys = Pick<MouseEvent, `shiftKey` | `altKey` | `ctrlKey` | `metaKey`>;

// The chat rail's gestures (ChatTabList.onRowClick): Shift a range, Alt a column beside (only ever adding), Ctrl/Cmd a
// column toggled among several; Alt rather than bare Ctrl, which is macOS's secondary click on a card that also drags.
const paneAsk = (keys: PaneKeys, shown: boolean, several: boolean): `range` | `beside` | `unpane` | undefined => {
    const intent = clickIntent(keys);
    if (intent === `range`) {
        return `range`;
    }
    if (keys.altKey) {
        return `beside`;
    }
    if (intent !== `toggle`) {
        return undefined;
    }
    return shown && several ? `unpane` : `beside`;
};

// The cards a Shift+click range covers in the order they are drawn (rangeSelect), matched by id.
const paneRange = (order: readonly FleetAgent[], anchor: string | undefined, agent: FleetAgent): FleetAgent[] => {
    const ids = rangeSelect(
        order.map((card) => card.id),
        anchor,
        agent.id,
    );
    return ids === undefined ? [agent] : order.filter((card) => ids.includes(card.id));
};

export interface RingHost {
    readonly mobile: Readonly<Ref<boolean>>;
    // The app-wide chat strip, never this window's own tab list, which is a stale shadow once the chat is popped out.
    readonly strip: Readonly<Ref<Strip>>;
    // The chat drawn wide, the only form that shows a run's diagram; the docked panel always shows the focused chat.
    readonly wide: Readonly<Ref<boolean>>;
    readonly runs: Readonly<Ref<readonly WorkflowRun[]>>;
}

// How long a link's ring stays on the card it focused (ms).
const FOCUS_FLASH_MS = 4_000;

// The ring: the docked chat's card on desktop, or for a while the one a link just focused. Board-wide state, not a
// paint, since the Finished window and cross-board selections read it too.
export const useCardRing = (host: RingHost) => {
    const { mobile, strip } = host;
    const flashId = ref<string | undefined>(undefined);
    let flashTimer: ReturnType<typeof setTimeout> | undefined;
    const flash = (id: string): void => {
        flashId.value = id;
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => (flashId.value = undefined), FOCUS_FLASH_MS);
    };
    onScopeDispose(() => clearTimeout(flashTimer));
    // A run's diagram points the chat at no one conversation; the panel's own predicate, a followed run drawing it too.
    const runGraphUp = computed(
        () =>
            host.wide.value &&
            showingRunGraph(
                host.runs.value.find((run) => run.runId === strip.value.run?.runId),
                strip.value.run,
                strip.value.panes,
            ),
    );
    const highlightId = computed(() => flashId.value ?? (mobile.value || runGraphUp.value ? undefined : strip.value.active));
    // Other panes wear a fainter ring, a split being chats read side by side rather than a ranking; cleared by the same
    // states as the ring.
    const inPane = (id: string): boolean => {
        const { panes: shown } = strip.value;
        return !mobile.value && !runGraphUp.value && shown.length > 1 && shown.includes(id);
    };
    return { flashId, highlightId, inPane, flash };
};

export interface FocusHost {
    readonly ring: {
        readonly flashId: Ref<string | undefined>;
        readonly highlightId: Readonly<Ref<string | undefined>>;
        readonly flash: (id: string) => void;
    };
    readonly lanes: {
        readonly paneOrder: Readonly<Ref<readonly FleetAgent[]>>;
        readonly finishedWindow: Readonly<Ref<{ readonly shown: readonly FleetAgent[] }>>;
        // The card a child rides under (childFold), which is what the window holds; a card answers for itself.
        readonly cardOf: (agent: FleetAgent) => FleetAgent;
    };
    readonly filter: {
        readonly active: Readonly<Ref<boolean>>;
        readonly matches: (agent: FleetAgent) => boolean;
        readonly clear: () => void;
        // What the filter reads, its case rule, and the line it found a card by: what a chat opened from the results opens at.
        readonly needle: Readonly<Ref<string>>;
        readonly matchCase: Readonly<Ref<boolean>>;
        readonly snippetOf: (agent: FleetAgent) => { readonly text: string } | undefined;
        readonly sessionMatches: Readonly<Ref<readonly { readonly id: string; readonly title: string; readonly snippet?: { readonly text: string } | undefined }[]>>;
    };
    readonly agents: {
        readonly open: (agent: FleetAgent, mode?: `peek` | `keep`) => void;
        readonly markSeen: (id: string) => void;
        readonly agentById: (id: string) => FleetAgent | undefined;
    };
    // A drag's pointerup lands as a click on the card it started from, which must not also open it (useAgentDrag).
    readonly drag: { readonly consumeSuppressedOpen: () => boolean };
    readonly move: (event: ViewEvent) => void;
    // Scrolls a card into view once it is drawn.
    readonly reveal: (id: string) => Promise<void>;
    readonly router: Router;
    readonly route: { readonly query: LocationQuery };
    readonly mobile: Readonly<Ref<boolean>>;
    readonly strip: Readonly<Ref<Strip>>;
    readonly summon: (summons: Summons) => void;
}

// A double-click on a card with no changes to read (AgentCard.openPage): its two clicks opened the chat as a look, so this
// keeps it and puts the caret in its composer, an editor's preview-then-pin. Never the review page, which would say only
// that nothing changed (2026-11-04).
const enterChat = (agent: FleetAgent, open: (agent: FleetAgent) => void, keep: (agent: FleetAgent) => void): void => {
    open(agent);
    keep(agent);
    showChat();
    focusComposer();
};

// Tells the chat a press opens what the query was after (foundInChat.ts). Said before the chat opens, so its pane mounts
// knowing what to go to; a chat opened with no query is not looked in.
const useLookFor = ({ filter, mobile }: FocusHost): ((conversationId: string, quote: string | undefined) => void) => {
    const lookNoMore = (): void => {
        lookedFor.value = undefined;
    };
    // Another query, or none: what is lit in the open chat answers the one it was opened with.
    watch([filter.needle, filter.matchCase, filter.active], lookNoMore);
    // The field goes with the board, and with it the way to put the words out. On a phone the board gives way to the very chat
    // that was opened, which puts them out itself when it is left (foundInChat.ts).
    onScopeDispose(() => {
        if (!mobile.value) {
            lookNoMore();
        }
    });
    return (conversationId, quote) => {
        lookedFor.value = filter.active.value ? { conversationId, words: filter.needle.value, matchCase: filter.matchCase.value, quote } : undefined;
    };
};

// What a link to a card does.
const followFocusLink = (host: FocusHost): void => {
    const { ring, agents, filter, router, route, mobile } = host;
    // Another surface hands a just-started agent over as `?focus=<id>`, a fresh turn having no diff yet to review.
    const requestedFocus = ref<string | undefined>(undefined);
    watch(
        () => route.query[`focus`],
        (value) => {
            if (typeof value === `string` && value !== ``) {
                requestedFocus.value = value;
            }
        },
        { immediate: true },
    );
    // Waits for the card, which can arrive after its id; one-shot, so a reload or Back doesn't re-focus a card left since.
    watch(
        () => (requestedFocus.value === undefined ? undefined : agents.agentById(requestedFocus.value)),
        async (agent) => {
            if (agent === undefined) {
                return;
            }
            requestedFocus.value = undefined;
            void router.replace({ query: { ...route.query, focus: undefined } });
            // Uncovers the card: the window lifts itself only for a ring, which a phone loses with the flash.
            if (filter.active.value && !filter.matches(agent)) {
                filter.clear();
            }
            if (agent.archivedAt !== undefined) {
                host.move({ kind: `uncover`, into: `archive` });
            } else if (mobile.value && !host.lanes.finishedWindow.value.shown.some((candidate) => candidate.id === host.lanes.cardOf(agent).id)) {
                host.move({ kind: `uncover`, into: `lane` });
            }
            agents.open(agent);
            ring.flash(agent.id);
            // Here, not through the selection watch: a link may name the card the chat already points at, moving no ring.
            await host.reveal(agent.id);
        },
        { immediate: true },
    );
};

// What a press on a card does, and what a link to one does. A click focuses rather than navigates: it points the chat at
// the card, shows its turns and rings it, cheap and reversible, so clicking down a lane is skimming; a phone has no dock
// and navigates.
export const useCardFocus = (host: FocusHost) => {
    const { ring, agents, filter, router, mobile, strip, summon } = host;
    // The card a Shift+click range runs from: the last one clicked here, else the chat's own.
    let paneAnchor: string | undefined;
    // A selection this board made itself, so the reveal below stands down for the card already under the cursor.
    let selectedHere: string | undefined;
    // The card whose review page is being opened right now, so it stays visibly active while the board holds over the load.
    const openingId = ref<string | undefined>(undefined);
    const leaveTo = (agent: FleetAgent, to: string): void => {
        openingId.value = agent.id;
        void Promise.resolve(router.push(to)).then(
            (failure) => {
                if (failure !== undefined && openingId.value === agent.id) {
                    openingId.value = undefined;
                }
            },
            () => {
                if (openingId.value === agent.id) {
                    openingId.value = undefined;
                }
            },
        );
    };

    const summonCards = (verb: `beside` | `panes`, cards: readonly FleetAgent[], focus: string): void => {
        summon({ kind: `reveal`, verb, entries: cards.map((card) => agentTabOf(agentSeed(card))), focus, caret: false });
        for (const card of cards) {
            agents.markSeen(card.id);
        }
    };
    // At N panes, what's selected IS what's on screen, so a modified click gives that chat a column there.
    const paneGesture = (agent: FleetAgent, event: MouseEvent): boolean => {
        const ask = paneAsk(event, strip.value.panes.includes(agent.id), strip.value.panes.length > 1);
        if (ask === undefined) {
            return false;
        }
        if (ask === `range`) {
            summonCards(`panes`, paneRange(host.lanes.paneOrder.value, paneAnchor ?? strip.value.active, agent), agent.id);
            return true;
        }
        paneAnchor = agent.id;
        if (ask === `unpane`) {
            summon({ kind: `reveal`, verb: `unpane`, entries: [], focus: agent.id, caret: false });
            return true;
        }
        summonCards(`beside`, [agent], agent.id);
        return true;
    };

    const agentPath = (agent: FleetAgent): string => here(page.agent(agent.id));
    // Another box's agent, read from that box by the page, which takes the box from `?sandbox=` and stays in this one.
    const remotePath = (agent: FleetAgent): string => here(page.agent(agent.id, { query: { sandbox: agent.sandboxId } }));
    const agentHref = (agent: FleetAgent): string => router.resolve(isRemote(agent) ? remotePath(agent) : agentPath(agent)).href;
    // Keeps a chat this board only opened for a look. A summons: the tab lives in whichever window draws the chat, and a
    // local promotion alone would be swept on that window's next focus move.
    const keepAgent = (agent: FleetAgent): void => summon({ kind: `keep`, conversationIds: [agent.id] });
    // The deliberate view change: points the chat at the agent and walks to its page, which makes the look a keep.
    const reviewAgent = (agent: FleetAgent): void => {
        // End any click-triggered chat view transition so <Stage> keeps the live board (and its opening blade) over the load.
        endTurn();
        // Another box's card mints no tab, which would file into the chat pointed at THIS daemon; its page reaches that box.
        if (isRemote(agent)) {
            leaveTo(agent, remotePath(agent));
            return;
        }
        agents.open(agent);
        keepAgent(agent);
        leaveTo(agent, agentPath(agent));
    };
    // Another box's card has no chat here, so its page, where its click went too.
    const enterAgent = (agent: FleetAgent): void => {
        if (isRemote(agent)) {
            reviewAgent(agent);
            return;
        }
        openingId.value = undefined;
        enterChat(agent, agents.open, keepAgent);
    };
    const lookFor = useLookFor(host);
    const focusAgent = (agent: FleetAgent, event?: MouseEvent): void => {
        if (host.drag.consumeSuppressedOpen()) {
            return;
        }
        // The docked chat cannot point across sandboxes, so another box's card opens its review, where the crossing lives.
        if (isRemote(agent)) {
            reviewAgent(agent);
            return;
        }
        openingId.value = undefined;
        // The reader is pointing the board somewhere themselves, so whatever a link was ringing is over.
        ring.flashId.value = undefined;
        selectedHere = agent.id;
        lookFor(agent.id, filter.snippetOf(agent)?.text);
        // The head of the focus trace (focusTrace.ts): the click itself, before anything downstream can move it.
        traceFocus(`board-click`, { id: agent.id, status: agent.status });
        if (event !== undefined && !mobile.value && paneGesture(agent, event)) {
            return;
        }
        paneAnchor = agent.id;
        // A phone paints the press first: opening the chat and walking to its page is a whole screen of work, and done in
        // the tap's own task the card shows nothing until that screen is built (afterPaint.ts). The desktop's pane is
        // beside the board, where the open is the answer to the click.
        if (mobile.value) {
            void afterPaint().then(() => {
                agents.open(agent, `peek`);
                void router.push(agentPath(agent));
            });
            return;
        }
        // The reset the modifiers are defined against (`show` collapses any split), opened as a look (Conversation.peek).
        // The chat left stands until the one opened has its words and its dock.
        void turnPressed(() => {
            agents.open(agent, `peek`);
            showChat();
        });
    };
    // The chat itself, kept, for an ask answered on its card there (drillTarget): the card is drawn in the transcript
    // and above the composer, where a phone's agent page opens too. Never the review page, which draws no such card.
    const answerAgent = (agent: FleetAgent): void => {
        ring.flashId.value = undefined;
        selectedHere = agent.id;
        agents.open(agent);
        if (mobile.value) {
            void router.push(agentPath(agent));
            return;
        }
        showChat();
    };
    // A card's press, and a double-click on a child's row: the chat for an ask or a spent allowance, the review otherwise.
    // Another box's card has no chat this window can point at, so its page, where the crossing lives, as before.
    const drillIn = (agent: FleetAgent): void => {
        if (!isRemote(agent) && drillTarget(agent) === `chat`) {
            answerAgent(agent);
            return;
        }
        reviewAgent(agent);
    };
    // A tray row for a subagent the card's runtime ran in-process: it has no chat of its own, so its transcript is shown
    // in the card's chat, in the card's column, the way a spawned child's row opens that child's chat. A phone walks to
    // the card's page, where that chat is.
    const focusSubagent = (card: FleetAgent, subagent: SubagentSession): void => {
        if (host.drag.consumeSuppressedOpen()) {
            return;
        }
        // A task handed to a linked sandbox has no transcript here: it opens where it runs.
        if (openLinkedSubagent(subagent)) {
            return;
        }
        ring.flashId.value = undefined;
        traceFocus(`board-click`, { id: card.id, subagent: subagent.id });
        summon({ kind: `subagent`, parent: agentTabOf(agentSeed(card)), id: subagent.id });
        agents.markSeen(card.id);
        if (mobile.value) {
            void router.push(agentPath(card));
        }
    };
    // The board's ×, the only exit for a card with no registry entry: ends the conversation everywhere, words and all,
    // unlike the chat rail's ×, which only takes a chat off that surface and sets its words aside.
    const closeAgent = (agent: FleetAgent): void => {
        summon({ kind: `close`, conversationIds: [agent.id] });
    };
    // A conversation no card stands for opens as an ordinary tab.
    const openSession = (id: string): void => {
        const conversationId = uuid();
        const found = filter.sessionMatches.value.find((session) => session.id === id);
        lookFor(conversationId, found?.snippet?.text);
        summon({
            kind: `reveal`,
            verb: `show`,
            entries: [{ conversationId, sessionRef: id, title: found?.title }],
            focus: conversationId,
            caret: false,
        });
    };

    // A selection made off the board (a chat tab, History) scrolls to its card: a ring out of view reads as a dead click.
    watch(ring.highlightId, (id) => {
        // Consumed on sight: the mark is about one selection, not a standing claim.
        const ours = id === selectedHere;
        selectedHere = undefined;
        if (id === undefined || ours) {
            return;
        }
        void host.reveal(id);
    });

    followFocusLink(host);

    return { focusAgent, focusSubagent, reviewAgent, enterAgent, drillIn, keepAgent, closeAgent, agentHref, openSession, openingId };
};
