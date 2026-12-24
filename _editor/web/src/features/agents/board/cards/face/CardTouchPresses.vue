<!-- An agent card's presses in its header where no pointer hovers (CardHoverBar's place elsewhere): a phone's behind one ⋯
     sheet, or the lone press itself, a tablet's the ⋯ that opens the board's menu. Always drawn, quieter than the ink around
     it: with no hover to reveal it on, a hidden press is one nobody finds. Its parent draws it only while it holds
     something. -->
<script setup lang="ts">
import { type ActionItem, OverflowActions, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

defineProps<{
    actions: readonly ActionItem[];
    // The board's one menu stands for the presses (AgentCard `menus`).
    menu: boolean;
    // What the phone's sheet is headed with.
    title: string;
}>();
const emit = defineEmits<{ menu: [event: MouseEvent] }>();

const t = useT();
const { coarse } = useDevice();
// 20px ink, a 44px hit (`touch-target`), an ink-tint hover, since `bg-overlay` vanishes on a selected card and in the light scheme.
const PRESS = `touch-target flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted opacity-60 transition hover:bg-content/10 hover:text-content`;
</script>

<template>
    <!-- Clustered tight where a pointer is fine; a touch target is 44px, so a coarse one keeps the gap. -->
    <span class="flex shrink-0 items-center" :class="coarse ? 'gap-2.5' : 'gap-0.5'">
        <OverflowActions :actions="actions" :button-class="PRESS" :header="title" />
        <button
            v-if="menu"
            type="button"
            :class="PRESS"
            :aria-label="t(`ui.action.moreActions`)"
            aria-haspopup="menu"
            v-tooltip.top="t(`ui.action.moreActions`)"
            @click.stop="emit(`menu`, $event)"
        >
            <Icon name="ellipsis" class="text-sm" />
        </button>
    </span>
</template>
