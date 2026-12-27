<script setup lang="ts">
import { ResponsiveOverlay } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import type { SendLater } from "../../../../models/conversations/drafts/sendLater";
import ComposerSendLater from "../../composer/later/ComposerSendLater.vue";
import { useHeldTurnTime } from "./heldTurnTime";

/* When the turn a spent allowance holds goes again: at the reset, or at a time of the reader's own (heldTurnTime.ts). One panel, opened from wherever that time is read: the card's "Send again" and the composer's time. */

const { cross = `end` } = defineProps<{ anchor: HTMLElement | undefined; cross?: `start` | `end` }>();
const open = defineModel<boolean>({ required: true });

const t = useT();
const view = usePaneView();
const { goes, resetAt, pick } = useHeldTurnTime(view);
const panel = ref<InstanceType<typeof ComposerSendLater>>();
const picked = (later: SendLater): void => {
    open.value = false;
    pick(later);
};
</script>

<template>
    <ResponsiveOverlay v-model="open" @update:model-value="!$event && panel?.keepSheetPick()" :anchor="anchor" :cross="cross" :header="t(`chat.sendLater.reschedule`)" panel-class="w-80 p-1">
        <ComposerSendLater
            ref="panel"
            :conversation="view.conversation.value"
            :picked="goes"
            :held-until="resetAt"
            @pick="picked"
        />
    </ResponsiveOverlay>
</template>
