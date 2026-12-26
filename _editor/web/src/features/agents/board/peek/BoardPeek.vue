<!-- THE BOARD'S ONE HOVER: a panel beside the card the pointer rests on, holding all the card says (CardPeek), in place of a
     small box per glyph. It follows the pointer from card to card as one panel that moves rather than one that blinks, and it
     takes no pointer itself, so it never stands between the reader and the card or lane it lies over. -->
<script setup lang="ts">
import type { Placement } from "@intentic/ui";
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";
import { subjectOf } from "../../../../models/fleet/board/peek";
import { answerableAsk } from "../../../../models/fleet/presses/boardAnswer";
import { useBoardPeek } from "./boardPeek";
import CardPeek from "./CardPeek.vue";
import { placePeek } from "./placePeek";
import SubagentPeek from "./SubagentPeek.vue";

const props = defineProps<{
    board: HTMLElement | undefined;
    // The pointer has a card in hand.
    held: boolean;
}>();

const board = computed(() => props.board);
const { shown, anchor, fact, hide } = useBoardPeek({ board, held: () => props.held });
const subject = computed(() => (shown.value && anchor.value !== undefined ? subjectOf(anchor.value) : undefined));
// A command wants a longer line than a list of facts does.
const wide = computed(() => subject.value?.kind === `card` && answerableAsk(subject.value.agent)?.program !== undefined);

const box = useTemplateRef<HTMLElement>(`box`);
const placement = ref<Placement>();
const place = (): void => {
    const card = anchor.value;
    const panel = box.value;
    if (card === undefined || panel === null || props.board === undefined) {
        return;
    }
    // The card went from under the panel: filed, or moved to where it is not drawn.
    if (!card.isConnected || card.offsetParent === null) {
        hide();
        return;
    }
    const { innerWidth, innerHeight } = card.ownerDocument.defaultView ?? globalThis.window;
    placement.value = placePeek({
        card: card.getBoundingClientRect(),
        board: props.board.getBoundingClientRect(),
        size: { width: panel.offsetWidth, height: panel.offsetHeight },
        view: { width: innerWidth, height: innerHeight },
    });
};
// What it holds grows and shrinks with the card (a permission asked, a check reported), and so does where it fits.
const resized = new ResizeObserver(place);
watch(box, (panel) => {
    resized.disconnect();
    if (panel === null) {
        // Put away, so the next one appears where it belongs instead of sliding in from here.
        placement.value = undefined;
        return;
    }
    resized.observe(panel);
});
// Again once the words of the card now shown are drawn, whose height the last card's does not say.
watch(anchor, () => void nextTick(place), { flush: `post` });
watch(() => props.held, (held) => held && hide());
onBeforeUnmount(() => resized.disconnect());
</script>

<template>
    <Teleport v-if="subject !== undefined && anchor !== undefined" :to="anchor.ownerDocument.body">
        <div
            ref="box"
            role="tooltip"
            class="ui-anchored pointer-events-none top-0 left-0 z-50"
            :class="[wide ? `w-104` : `w-80`, placement === undefined ? `invisible` : `motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out`]"
            :style="placement === undefined ? undefined : { transform: `translate(${Math.round(placement.left)}px, ${Math.round(placement.top)}px)`, maxHeight: `${placement.maxHeight}px` }"
            data-board-peek
        >
            <div class="ui-anchored-surface p-3">
                <CardPeek v-if="subject.kind === `card`" :agent="subject.agent" :call="subject.call" :fact="fact" />
                <SubagentPeek v-else :session="subject.session" :provider="subject.provider" :fact="fact" />
            </div>
        </div>
    </Teleport>
</template>
