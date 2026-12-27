<!-- THE BOARD'S ONE HOVER: what the mark a card starts with stands for and what the card had no room to say, over the card's edge while the
     pointer is on that mark (boardPeek.ts). It appears in its place and goes from it, never moving, and it takes no pointer
     itself, so it never stands between the reader and the card it lies over. -->
<script setup lang="ts">
import type { Placement } from "@intentic/ui";
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";
import { peekSubjectAt } from "../../../../models/fleet/board/peek";
import { useBoardPeek } from "./boardPeek";
import CardPeek from "./CardPeek.vue";
import CommandPeek from "./CommandPeek.vue";
import { placePeek } from "./placePeek";
import { shownWords } from "./shownWords";
import SubagentPeek from "./SubagentPeek.vue";

const props = defineProps<{
    board: HTMLElement | undefined;
    // The pointer has a card in hand.
    held: boolean;
}>();

const board = computed(() => props.board);
const { shown, spot, hide } = useBoardPeek({ board, held: () => props.held });
const raised = computed(() => {
    const at = shown.value ? spot.value : undefined;
    const card = at?.closest<HTMLElement>(`[data-peek]`);
    if (at === undefined || !card) {
        return undefined;
    }
    const command = at.dataset[`peekAt`] === `command`;
    // What the card says in full as the peek comes up, which the peek then leaves out.
    return { at, card, command, words: command ? `` : shownWords(card) };
});
const subject = computed(() => (raised.value === undefined ? undefined : peekSubjectAt(raised.value.card)));
// Of its own for each spot, so the next one fades in where it belongs rather than the last one jumping there.
const key = computed(() => (subject.value === undefined ? `` : `${raised.value?.command === true}:${subject.value.kind === `card` ? subject.value.agent.id : subject.value.session.id}`));

const box = useTemplateRef<HTMLElement>(`box`);
const placement = ref<Placement>();
const place = (): void => {
    const panel = box.value;
    if (raised.value === undefined || panel === null) {
        return;
    }
    const { at, card, command } = raised.value;
    // The card went from under the panel: filed, or moved to where it is not drawn.
    if (!at.isConnected || at.offsetParent === null) {
        hide();
        return;
    }
    const { innerWidth, innerHeight } = card.ownerDocument.defaultView ?? globalThis.window;
    placement.value = placePeek({
        about: (command ? at : card).getBoundingClientRect(),
        spot: at.getBoundingClientRect(),
        side: command ? `bottom` : `top`,
        bar: card.querySelector(`[data-card-bar]`)?.getBoundingClientRect(),
        size: { width: panel.offsetWidth, height: panel.offsetHeight },
        view: { width: innerWidth, height: innerHeight },
    });
};
// What it holds grows and shrinks with the card (a step done, a check reported), and so does where it fits.
const resized = new ResizeObserver(place);
// Measured and placed before it is first painted, so it is never seen anywhere else.
watch(
    box,
    (panel) => {
        resized.disconnect();
        placement.value = undefined;
        if (panel !== null) {
            place();
            resized.observe(panel);
        }
    },
    { flush: `post` },
);
watch(() => props.held, (held) => held && hide());
onBeforeUnmount(() => resized.disconnect());
</script>

<template>
    <Teleport v-if="subject !== undefined && raised !== undefined" :to="raised.card.ownerDocument.body">
        <!-- A card with nothing more to say than its face raises nothing. A command wants a longer line than facts do. -->
        <div
            :key="key"
            ref="box"
            role="tooltip"
            class="ui-anchored pointer-events-none z-50 has-[[data-peek-body]:empty]:hidden"
            :class="[raised.command ? `w-104` : `w-max max-w-72`, placement === undefined ? `invisible` : ``]"
            :style="{ left: `${Math.round(placement?.left ?? 0)}px`, top: `${Math.round(placement?.top ?? 0)}px`, maxHeight: placement === undefined ? undefined : `${placement.maxHeight}px` }"
            data-board-peek
        >
            <div class="ui-anchored-surface px-2.5 py-2">
                <SubagentPeek v-if="subject.kind === `subagent`" :session="subject.session" :provider="subject.provider" :shown="raised.words" />
                <CommandPeek v-else-if="raised.command" :agent="subject.agent" />
                <CardPeek v-else :agent="subject.agent" :call="subject.call" :riding="subject.riding === true" :shown="raised.words" />
            </div>
        </div>
    </Teleport>
</template>
