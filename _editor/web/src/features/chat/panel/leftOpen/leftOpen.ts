import { type LeftOpen, leftOpenCouldDo, leftOpenForYou, type LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { computed, type ComputedRef } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { useAgents } from "../../../../models/fleet/useAgents";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";

// WHAT A CLOSING ASKS AND WHAT IT LEFT, kept where the next message is written. The sandbox reads both off the turn's own
// reply and sorts them (the daemon's conversations/left-open/), so they stay here once the reply has scrolled away. They
// are two lines of the dock because they ask for two different things: `forYou` waits on the reader and holds the card in
// Attention (ChatLeftAsks), `couldDo` waits on nobody and is there for a press (ChatCouldDo). Until 2026-12-24 one line
// listed both under "Left open", so half of what called the reader over asked them nothing.

export interface PaneLeftOpen {
    readonly agent: ComputedRef<FleetAgent | undefined>;
    /** What is on the record, whole; undefined while a turn streams here, whose own closing says it anew. */
    readonly held: ComputedRef<LeftOpen | undefined>;
    readonly forYou: ComputedRef<readonly LeftOpenItem[]>;
    readonly couldDo: ComputedRef<readonly LeftOpenItem[]>;
}

export const useLeftOpen = (): PaneLeftOpen => {
    const { conversation, streaming } = usePaneView();
    const { agentById } = useAgents();
    const agent = computed(() => agentById(conversation.value.conversationId));
    const held = computed(() => (streaming.value ? undefined : agent.value?.leftOpen));
    return {
        agent,
        held,
        forYou: computed(() => leftOpenForYou(held.value)),
        couldDo: computed(() => leftOpenCouldDo(held.value)),
    };
};
