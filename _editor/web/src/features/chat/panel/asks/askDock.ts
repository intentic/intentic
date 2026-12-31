import { callersUnder, placesOf } from "@intentic/sandbox-contract/models/board/places";
import { gateAskOn, withGateNeed } from "@intentic/sandbox-contract/policy/guardrails/gate-card";
import { isOpenNeed } from "@intentic/sandbox-contract/schemas/needs";
import { type ComputedRef, computed, type InjectionKey, inject, nextTick, provide, ref, type Ref, shallowRef, watch, watchEffect } from "vue";
import { agentDisplayTitle } from "../../../../models/agent-status/agentStatus-meta";
import { type ChildStanding, dockedBody, type PendingAsk, pendingAsksReader, waitKindOf } from "../../../../models/conversations/panel/pendingAsks";
import type { ConversationView } from "../../../../models/conversations/panel/useChat-view";
import type { CardAnswer } from "../../../../models/conversations/session/cardReplies";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useNeeds } from "../../../../models/needs/useNeeds";
import type { DockBox } from "../../dock/dockSeats";
import { useAskEnding } from "./askEnding";
import { lineOptions } from "./askOptions";
import { openChatOf } from "./openChat";
import { askRowIn, focusAsk, revealRow, roomAbove } from "./waitingCard";

// The least room above the footer a row is worth showing in, in px: under it the dock folds out of the way first.
const ROOM_TO_READ = 220;

// ONE PANE'S DOCK OF ASKS, shared by the dock above its composer (ChatAskDock) and the rows of its transcript
// (ChatMessageView): which asks wait, which one the dock has open, and whether it is folded. Provided by the pane, the
// one ancestor of both. A row whose card the dock carries draws a one-line stub where it was asked (ChatAskStub), so the
// same live card is never drawn twice, and its press opens the dock on it.

export interface AskDock {
    /** Every ask this chat waits on a person for, oldest first, and for a moment the need that just ended in the dock (askEnding.ts). */
    readonly asks: ComputedRef<readonly PendingAsk[]>;
    /** Their one place in the dock over the composer, as whichever of them is up fills it (dockSeats.ts). */
    readonly seat: ComputedRef<{ readonly seat: "ask"; readonly about: readonly string[]; readonly count: number }>;
    /** The ask the dock has up: the reader's pick, and once that one is answered the one after it; else the oldest that parks the turn. */
    readonly selected: ComputedRef<PendingAsk | undefined>;
    /** Whether the dock shows the picked ask's whole card, or only its line. */
    readonly open: ComputedRef<boolean>;
    /** Whether this reader may answer, or only follows the chat. */
    readonly canDrive: ComputedRef<boolean>;
    /** Whether any of them parks the turn, which goes nowhere without it. */
    readonly parked: ComputedRef<boolean>;
    /** Whether the one that is up was brought up by the reader, rather than come to its turn. */
    readonly brought: ComputedRef<boolean>;
    /** Brings an ask up where it is answered: its whole card, or its line where the options are on it. */
    readonly pick: (key: string) => void;
    /** Between the whole card and its line. */
    readonly toggle: () => void;
    /** Whether the dock draws this ask's whole card, so the row it was asked in draws only a stub. */
    readonly holds: (key: string) => boolean;
    readonly find: (key: string) => PendingAsk | undefined;
    /** From a stub: open the dock on this ask and hand its answer the keyboard. */
    readonly answer: (key: string) => void;
    /** From the dock: the row the ask was made in, brought on screen above the footer, read back to where it is not loaded yet. */
    readonly showInChat: (key: string) => Promise<void>;
    /** Answers a card, a question with what is in the message box beside its picks; whether it took it. */
    readonly give: (requestId: string, answer: CardAnswer) => Promise<boolean>;
    /** Answers a card the dock carries, then follows the turn it lets go on. */
    readonly reply: (requestId: string, answer: CardAnswer) => Promise<void>;
    readonly settling: (requestId: string) => boolean;
    /** The dock's own element, while it is drawn: what the presses above find the ask's body and the pane in. */
    readonly element: Ref<HTMLElement | undefined>;
}

const ASK_DOCK: InjectionKey<AskDock> = Symbol(`ask-dock`);

export interface AskDockHost {
    readonly view: ConversationView;
    readonly canDrive: () => boolean;
    /** Follows the transcript's foot again: an answer from the dock lets the turn go on, and that is what to watch. */
    readonly pin: () => void;
    /** Where this pane's transcript is not drawn: the way to where it is, which showing an ask in the chat then takes. */
    readonly toChat?: () => (() => void) | undefined;
    /** Stands the asks in the dock again, whichever line has their place (dockSeats.ts). */
    readonly raise?: () => void;
    /** The message box under the dock, where there is one. */
    readonly box?: () => DockBox | undefined;
}

// The reader's fold, per conversation, for this window's life: switching tabs and back keeps it.
const folds = new Map<string, boolean>();

// WHO CALLS THE READER THROUGH THIS CHAT, by the board's own word: its card stands in Attention for exactly these, so opening
// it always finds them. This box's conversations alone, since two boxes may name one alike.
const useCallers = (view: ConversationView): ComputedRef<readonly ChildStanding[]> => {
    const { fleet } = useAgents();
    return computed(() => {
        const { conversationId, box } = view.conversation.value;
        const here = fleet.value.filter((agent) => agent.sandboxId === box.value);
        const calling = new Set(callersUnder(placesOf(here), conversationId));
        return here.filter(({ id }) => calling.has(id)).map((agent) => ({ ...agent, title: agentDisplayTitle(agent) }));
    });
};

// THE CARDS OF OTHER CHATS the last reply asked the reader to answer (LeftOpenItem.card), each as the live one: the need
// itself, or the way to the chat for what only that can draw. One answered, or not this reader's to see, is on neither
// list. A turn streaming here says anew what it asks.
const useElsewhere = (view: ConversationView, store: Pick<ReturnType<typeof useNeeds>, "byId" | "asks">) => {
    const { agentById } = useAgents();
    const named = computed(() =>
        view.streaming.value ? [] : (agentById(view.conversation.value.conversationId)?.leftOpen?.items ?? []).flatMap(({ card }) => card ?? []),
    );
    return computed(() => {
        const needs = named.value.flatMap(({ need }) => (need === undefined ? [] : (store.byId(need) ?? [])));
        const chats = named.value.flatMap(({ conversationId, need }): ChildStanding[] => {
            const agent = agentById(conversationId);
            const waits = agent !== undefined && (waitKindOf(agent) !== undefined || store.asks.value.some((ask) => ask.id === need && isOpenNeed(ask)));
            return waits && !needs.some(({ id }) => id === need) ? [{ ...agent, title: agentDisplayTitle(agent) }] : [];
        });
        return { needs, chats };
    });
};

// WHAT PARKS THE TURN FIRST, and of those the oldest, until the reader picks one: the dock has room for one, and an agent
// that went on without its answer (a need) is not the one waiting; then THE PICK STAYS PUT: a newer ask arriving leaves it open, and
// answered it gives way to the one after it, in the order asked, rather than jumping back to the top.
const parks = ({ source }: PendingAsk): boolean => source === `card` || source === `undrawn`;
const usePick = (asks: ComputedRef<readonly PendingAsk[]>) => {
    const picked = ref<string | undefined>();
    let pickedAt = 0;
    watch(
        asks,
        (list) => {
            if (picked.value === undefined) {
                return;
            }
            const at = list.findIndex((ask) => ask.key === picked.value);
            if (at >= 0) {
                pickedAt = at;
                return;
            }
            picked.value = list[Math.min(pickedAt, list.length - 1)]?.key;
        },
        { immediate: true },
    );
    const choose = (key: string): void => {
        picked.value = key;
        pickedAt = Math.max(0, asks.value.findIndex((ask) => ask.key === key));
    };
    return { choose, selected: computed(() => asks.value.find((ask) => ask.key === picked.value) ?? asks.value.find(parks) ?? asks.value[0]) };
};

// OPEN WHEN THE TURN IS PARKED, folded to its line while the agent works on without the answer (a need) or where the line
// has the answers on it (askOptions.ts), unless the reader said otherwise. A card arriving that the reader has not seen
// opens it again: it is the next step there is.
const useFold = (asks: ComputedRef<readonly PendingAsk[]>, selected: ComputedRef<PendingAsk | undefined>, conversationId: () => string) => {
    const folded = ref<boolean | undefined>(folds.get(conversationId()));
    const parked = computed(
        () => asks.value.some(parks) && lineOptions(selected.value) === undefined,
    );
    let seenCards = new Set<string>();
    watch(
        asks,
        (list) => {
            const cards = list.filter((ask) => ask.source === `card`).map((ask) => ask.key);
            if (list.length === 0 || cards.some((key) => !seenCards.has(key))) {
                folded.value = undefined;
                folds.delete(conversationId());
            }
            seenCards = new Set(cards);
        },
        { immediate: true },
    );
    const setFolded = (value: boolean): void => {
        folded.value = value;
        folds.set(conversationId(), value);
    };
    const unfold = (ask: PendingAsk | undefined): void => {
        if (lineOptions(ask) === undefined) {
            setFolded(false);
            return;
        }
        folded.value = undefined;
        folds.delete(conversationId());
    };
    return { open: computed(() => (folded.value === undefined ? parked.value : !folded.value)), setFolded, unfold };
};

// A gate's card outlives the turn it was asked in, so one answered in another window once that turn is over settles on no
// stream this pane follows. Its need moves in every window, and the card is read off it.
const settleAnsweredElsewhere = (view: ConversationView, gateAsks: ReturnType<typeof useNeeds>["asks"]): void => {
    watchEffect(() => {
        if (!view.awaitingDecision.value) {
            return;
        }
        const over = new Map(gateAsks.value.filter((need) => !isOpenNeed(need)).map((need) => [need.id, need]));
        for (const message of view.messages.value) {
            const need = over.get(gateAskOn(message) ?? ``);
            if (need !== undefined) {
                view.conversation.value.transcript.attachCard(message.id, withGateNeed(message, need));
            }
        }
    });
};

// The row an ask was made in, reading the pages above until one holds it: it may be from long before the turns this window
// opened on. Undefined where none does, or a page could not be read.
const rowOfAsk = async (view: ConversationView, pane: ParentNode, key: string): Promise<HTMLElement | undefined> => {
    const { transcript } = view.conversation.value;
    for (;;) {
        const row = askRowIn(pane, key);
        const from = transcript.historyFrom.value;
        if (row !== undefined || !transcript.historyMore.value) {
            return row;
        }
        await transcript.loadOlder();
        if (transcript.historyFrom.value === from) {
            return undefined;
        }
        await nextTick();
    }
};

export const provideAskDock = (host: AskDockHost): AskDock => {
    const { view } = host;
    const conversationId = (): string => view.conversation.value.conversationId;
    const store = useNeeds();
    settleAnsweredElsewhere(view, store.asks);
    const needs = store.openFor(conversationId);
    // Gate asks answered here whose need has not heard yet: with no row to read as answered, each would stand there a
    // moment longer with its buttons on.
    const answered = ref<ReadonlySet<string>>(new Set());
    const gateNeeds = computed(() => store.asks.value.filter((need) => need.conversationId === conversationId() && isOpenNeed(need) && !answered.value.has(need.id)));
    const callers = useCallers(view);
    const elsewhere = useElsewhere(view, store);
    const read = pendingAsksReader();
    const waiting = computed(() =>
        read(view.messages.value, {
            ended: view.ending.value !== undefined,
            needs: [...needs.value, ...gateNeeds.value],
            needById: store.byId,
            callers: callers.value,
            elsewhere: elsewhere.value,
            waitsOn: view.waitsOn.value,
        }),
    );

    const { asks, over, shows } = useAskEnding(waiting, store.byId);
    const { choose, selected } = usePick(asks);
    const { open, setFolded, unfold } = useFold(asks, selected, conversationId);
    watch(
        () => {
            const ask = open.value ? selected.value : undefined;
            return ask?.source === `need` ? { ask, at: asks.value.indexOf(ask) } : undefined;
        },
        shows,
        { flush: `post`, immediate: true },
    );
    const element = shallowRef<HTMLElement | undefined>();
    const find = (key: string): PendingAsk | undefined => asks.value.find((ask) => ask.key === key);
    const broughtUp = ref<string | undefined>();
    const pick = (key: string): void => {
        broughtUp.value = key;
        choose(key);
        unfold(find(key));
        host.raise?.();
    };
    const answer = (key: string): void => {
        const ask = find(key);
        if (ask === undefined) {
            return;
        }
        pick(key);
        void nextTick(() => {
            const body = element.value?.querySelector<HTMLElement>(`[data-ask-body]`);
            if (body !== null && body !== undefined) {
                focusAsk(body, ask.source === `need` ? `other` : ask.kind);
            }
        });
    };
    // A footer that leaves the transcript too little room to show the row in (a phone, with the dock open over its other
    // strips) folds the dock first: asking to see where an ask was made is asking for the transcript.
    const showInChat = async (key: string): Promise<void> => {
        const ask = find(key);
        if (ask?.source === `need` && ask.need.conversationId !== conversationId()) {
            openChatOf(ask.need.conversationId);
            return;
        }
        const leave = host.toChat?.();
        if (leave !== undefined) {
            leave();
            return;
        }
        const pane = element.value?.closest(`.chat-pane`);
        const scroller = pane?.querySelector<HTMLElement>(`.chat-scroller`);
        if (pane === null || pane === undefined || scroller === null || scroller === undefined) {
            return;
        }
        const footer = (): HTMLElement | null => pane.querySelector<HTMLElement>(`.chat-footer`);
        if (open.value && roomAbove(scroller, footer()) < ROOM_TO_READ) {
            setFolded(true);
            await nextTick();
        }
        const row = await rowOfAsk(view, pane, key);
        if (row !== undefined) {
            revealRow(row, scroller, footer());
        }
    };
    const give = (requestId: string, choice: CardAnswer): Promise<boolean> => {
        const box = host.box?.();
        return choice.kind === `question` && choice.cancelled !== true && box?.rides.value === true
            ? box.answer(requestId, choice)
            : view.conversation.value.requests.reply(requestId, choice);
    };
    const reply = async (requestId: string, choice: CardAnswer): Promise<void> => {
        if (await give(requestId, choice)) {
            answered.value = new Set(answered.value).add(requestId);
            host.pin();
        }
    };

    const dock: AskDock = {
        asks,
        seat: computed(() => ({ seat: `ask`, about: asks.value.map(({ key }) => key), count: asks.value.length })),
        selected,
        open,
        canDrive: computed(host.canDrive),
        parked: computed(() => asks.value.some(parks)),
        brought: computed(() => find(broughtUp.value ?? ``) !== undefined),
        pick,
        toggle: () => setFolded(open.value),
        holds: (key) => {
            const ask = element.value === undefined || over(key) ? undefined : find(key);
            return ask !== undefined && dockedBody(ask);
        },
        find,
        answer,
        showInChat,
        give,
        reply,
        settling: (requestId) => view.conversation.value.requests.isReplying(requestId),
        element,
    };
    provide(ASK_DOCK, dock);
    return dock;
};

/** The pane's dock, where a pane provides one; a transcript drawn anywhere else draws its cards in full. */
export const useAskDock = (): AskDock | undefined => inject(ASK_DOCK, undefined);
