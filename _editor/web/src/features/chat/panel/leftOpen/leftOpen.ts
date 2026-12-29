import { type LeftOpen, leftOpenCouldDo, leftOpenForYou, type LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { computed, type ComputedRef } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { useAgents } from "../../../../models/fleet/useAgents";
import { sameEntries } from "../../../../models/fleet/useAgents-registry";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";

// WHAT A CLOSING ASKS AND WHAT IT LEFT, kept where the next message is written. The sandbox reads both off the turn's own
// reply and sorts them (the daemon's conversations/left-open/), so they stay here once the reply has scrolled away. Two
// kinds of thing: `forYou` waits on the reader and holds the card in Attention, `couldDo` waits on nobody.
//
// ONE LINE OF THE DOCK CARRIES BOTH (ChatLeftOpen), because the next message answers both: a turn it starts reads its own
// closing anew, and a question the reader's message passed over is off the record. For a day (2026-12-24) they were two
// lines, each with its own send, and one offer asked for there took the questions beside it away unanswered.

export interface PaneLeftOpen {
    readonly agent: ComputedRef<FleetAgent | undefined>;
    /** What is on the record, whole; undefined while a turn streams here, whose own closing says it anew. */
    readonly held: ComputedRef<LeftOpen | undefined>;
    /** Each list less what the next message already carries (`uncarried`). */
    readonly forYou: ComputedRef<readonly LeftOpenItem[]>;
    readonly couldDo: ComputedRef<readonly LeftOpenItem[]>;
}

/**
 * The items no message on its way names yet. One answered or asked for while its account is spent, or while the sandbox does
 * not answer, waits in the queue, the outbox or the composer, with no turn started to read the closing anew: offered again meanwhile, a second press would say it twice.
 * Taken back or typed over, it is offered again.
 */
const uncarried = (items: readonly LeftOpenItem[], messages: readonly string[]): readonly LeftOpenItem[] =>
    items.filter(({ text }) => !messages.some((message) => message.includes(text)));

export const useLeftOpen = (): PaneLeftOpen => {
    const { conversation, streaming, draft, queued } = usePaneView();
    const { agentById } = useAgents();
    const agent = computed(() => agentById(conversation.value.conversationId));
    const held = computed(() => (streaming.value ? undefined : agent.value?.leftOpen));
    // One that only asks for a card's answer is that card, among the asks (askDock.ts).
    const own = (items: readonly LeftOpenItem[]): readonly LeftOpenItem[] => items.filter(({ card }) => card === undefined);
    const onItsWay = computed(() => {
        const { inFlight, outbox } = conversation.value.turn;
        return [draft.value, ...[...queued.value, ...inFlight.sent.value, ...outbox.entries.value].map(({ text }) => text)];
    });
    // The same list while a key typed leaves it as it was, or the line is drawn again for every one.
    const offered = (of: (left: LeftOpen | undefined) => readonly LeftOpenItem[]) =>
        computed((before?: readonly LeftOpenItem[]) => {
            const now = uncarried(own(of(held.value)), onItsWay.value);
            return before !== undefined && sameEntries(before, now) ? before : now;
        });
    return { agent, held, forYou: offered(leftOpenForYou), couldDo: offered(leftOpenCouldDo) };
};
