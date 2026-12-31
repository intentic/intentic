<script setup lang="ts">
import { Button, Icon, type IconName, type TooltipValue } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { type ComponentPublicInstance, computed } from "vue";

// The controls depend on whether there is a draft and where it goes. Keep their tooltips and button renders out of the
// pane's per-keystroke update.
const props = defineProps<{
    stopShown: boolean;
    stopHint: TooltipValue;
    stopLabel: string;
    sendShown: boolean;
    sendDisabled: boolean;
    /** The press was made and waits for the sandbox (heldPress.ts). */
    held: boolean;
    sendHint: TooltipValue;
    caretShown: boolean;
    holdCaret: (held: Element | ComponentPublicInstance | null) => void;
    anyway: boolean;
    micShares: boolean;
    flashLater: boolean;
    scheduledLabel?: string;
    scheduledKind?: `picked` | `reopen`;
    scheduledWhen?: string;
    scheduledIcon: IconName;
    /** Nothing in the box, and the held turn goes by itself: the press is when, and opens what changes it (heldTurnTime.ts). */
    retimes: boolean;
    /** A question stands over the box, so what is sent is the reply to it (dockAnswer.ts). */
    replies: boolean;
    /** There is something in the box to send. */
    staged: boolean;
    /** How many conversations the press starts: one, but for a new chat on several models (severalStarts.ts). */
    starts: number;
    /** The press's name where it continues a stopped turn at the reopen, rather than sending words. */
    continueName?: string;
}>();
const emit = defineEmits<{ stop: [] }>();
const laterOpen = defineModel<boolean>("laterOpen", { required: true });
const t = useT();
// In words once there is something to send: the glyph alone was taken for Send's.
const said = computed(() => {
    if (props.held || props.scheduledLabel) {
        return undefined;
    }
    if (props.starts > 1) {
        return t(`chat.several.start`, { count: props.starts });
    }
    return props.replies && props.staged ? t(`chat.dock.reply`) : undefined;
});
// The press as a screen reader is told it: what it does, and when or how many times.
const name = computed(() => {
    if (props.continueName !== undefined) {
        return props.continueName;
    }
    if (!props.scheduledLabel) {
        if (props.starts > 1) {
            return t(`chat.several.starts`, { count: props.starts });
        }
        return props.replies ? t(`chat.dock.reply`) : t(`ui.action.send`);
    }
    return props.scheduledKind === `picked`
        ? t(`chat.sendLater.scheduleAria`, { when: props.scheduledWhen ?? props.scheduledLabel })
        : t(`chat.composerIntent.scheduleAria`, { when: props.scheduledLabel });
});
const caretHint = computed((): TooltipValue => ({ title: t(`chat.sendLater.title`), note: t(`chat.sendLater.caretNote`) }));
</script>

<template>
    <!-- Stop covers the entire live turn, including parked cards and one only the card says runs (ConversationView.turnStoppable), never a resume, which runs nothing to stop; once pressed (or the turn ended any other way) the turn reads as over, and Send takes the slot back. -->
    <Button
        v-if="stopShown"
        tier="boring"
        class="composer-send composer-stop shrink-0"
        data-turn-part="stop"
        @click="emit('stop')"
        v-tooltip.top="stopHint"
        :aria-label="stopLabel"
    >
        <Icon name="stop" class="text-sm" />
    </Button>
    <!-- Send, split: the press sends now (Enter too), the caret picks when else. A time on the press is when it
         goes: a spent allowance's reopen, or a booking the words came back with. Both halves are the kit's accent
         Button, painted by each look (chat.css gives only the shape); Send anyway wears the warning tone. -->
    <Button
        v-if="sendShown && retimes"
        :ref="holdCaret"
        tier="boring"
        class="composer-send composer-scheduled shrink-0"
        data-turn-part="send"
        :disabled="held"
        v-tooltip.top="sendHint"
        :aria-expanded="laterOpen"
        aria-haspopup="dialog"
        :aria-label="t(`chat.sendLater.rescheduleAria`, { when: scheduledWhen ?? scheduledLabel ?? `` })"
        @click="laterOpen = !laterOpen"
    >
        <Icon :name="scheduledIcon" class="text-xs" />
        <span class="max-w-32 truncate text-xs tabular-nums">{{ scheduledLabel }}</span>
        <Icon name="chevron-down" class="text-2xs" />
    </Button>
    <div v-else-if="sendShown" data-turn-part="send" class="flex shrink-0 items-center" :class="{ 'composer-yields': micShares && !scheduledLabel }">
        <Button
            type="submit"
            tier="accent"
            :tone="anyway ? `warning` : undefined"
            class="composer-send"
            :class="{
                'composer-scheduled': scheduledLabel,
                'composer-worded': said,
                'composer-split-main': caretShown,
                'composer-flash': flashLater,
            }"
            :disabled="sendDisabled || held"
            v-tooltip.top="sendHint"
            :aria-label="name"
        >
            <template v-if="scheduledLabel">
                <Icon :name="scheduledIcon" class="text-xs" />
                <span class="max-w-32 truncate text-xs tabular-nums">{{ scheduledLabel }}</span>
            </template>
            <template v-else>
                <Icon :name="held ? `clock` : replies ? `reply` : `send`" class="text-sm" />
                <span v-if="said" class="whitespace-nowrap text-xs">{{ said }}</span>
            </template>
        </Button>
        <!-- allow(buttons): the caret is the send's own other half, one split press rather than a second step. -->
        <Button
            v-if="caretShown"
            :ref="holdCaret"
            tier="accent"
            :tone="anyway ? `warning` : undefined"
            class="composer-send composer-split-caret"
            :class="{ 'composer-scheduled': scheduledLabel }"
            @click="laterOpen = !laterOpen"
            v-tooltip.top="caretHint"
            :aria-expanded="laterOpen"
            :aria-haspopup="true"
            :aria-label="t(`chat.sendLater.title`)"
        >
            <Icon name="chevron-down" class="text-2xs" />
        </Button>
    </div>
</template>
