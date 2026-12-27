<!-- How many a dock line stands for ("1/5", "+2"), and the press that opens the line out into all of them (ChatDockSheet). -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { inject, nextTick, ref } from "vue";
import ChatDockSheet from "./ChatDockSheet.vue";
import { DOCK_BOX } from "./dockBox";

/** `count`: where the line is among them if it goes through them ("1/5"), else how many more there are ("+2"). */
defineProps<{ count: string; header: string }>();

const t = useT();
const box = inject(DOCK_BOX, undefined);
/** Its caller may open it from elsewhere on the line. */
const open = defineModel<boolean>({ default: false });
const anchor = ref<HTMLElement>();
const close = async (): Promise<void> => {
    open.value = false;
    await nextTick();
    // The keyboard's place back on the count, unless a press went on to something else: the count of the line now up, where the press
    // brought another line in and this one's count went with it.
    const count = anchor.value ?? box?.value?.querySelector<HTMLElement>(`[data-dock-list]`);
    if (count && count.ownerDocument.activeElement === count.ownerDocument.body) {
        count.focus({ preventScroll: true });
    }
};
</script>

<template>
    <button
        ref="anchor"
        type="button"
        :class="ui.textButton({ tone: `quiet`, size: `xs` }, `px-1.5`)"
        :aria-expanded="open"
        :aria-label="`${t(`chat.dock.all`)} · ${count}`"
        v-tooltip.top="t(`chat.dock.all`)"
        data-dock-list
        @click="open = !open"
    >
        <span class="tabular-nums">{{ count }}</span>
    </button>
    <Teleport v-if="open" :to="box" :disabled="box === undefined">
        <ChatDockSheet :header="header" @close="close()"><slot :close="close" /></ChatDockSheet>
    </Teleport>
</template>
