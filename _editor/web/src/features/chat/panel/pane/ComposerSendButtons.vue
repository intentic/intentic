<script setup lang="ts">
import { Button, Icon, type IconName, type TooltipValue } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { type ComponentPublicInstance, computed } from "vue";
import type { OtherPress } from "../../composer/composerIntent";

// The controls depend on whether there is a draft and where it goes. Keep their tooltips and button renders out of the
// pane's per-keystroke update.
defineProps<{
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
    /** The press answers the question over the box rather than sending a message. */
    answers: boolean;
    /** The other of the two, while the words in the box could be either (dockAnswer.ts). */
    other?: OtherPress;
    otherDisabled: boolean;
    /** The press's name where it continues a stopped turn at the reopen, rather than sending words. */
    continueName?: string;
}>();
const emit = defineEmits<{ stop: []; other: [] }>();
const laterOpen = defineModel<boolean>("laterOpen", { required: true });
const t = useT();
const caretHint = computed((): TooltipValue => ({ title: t(`chat.sendLater.title`), note: t(`chat.sendLater.caretNote`) }));
</script>

<template>
    <!-- Stop covers the entire live turn, including parked cards and one only the card says runs (ConversationView.turnStoppable), never a resume, which runs nothing to stop; once pressed (or the turn ended any other way) the turn reads as over, and Send takes the slot back. -->
    <Button
        v-if="stopShown"
        tier="boring"
        class="composer-send composer-stop shrink-0"
        :class="{ 'composer-spare': other }"
        @click="emit('stop')"
        v-tooltip.top="stopHint"
        :aria-label="stopLabel"
    >
        <Icon name="stop" class="text-sm" />
    </Button>
    <!-- WORDS UNDER A QUESTION COULD BE ITS ANSWER OR A MESSAGE, and both presses stand here, where the reader looks before
         pressing: the one Enter does is the bright one in the corner, as ever, and this is the other. Answer keeps its word in either
         place, since its glyph alone was taken for Send's. -->
    <Button
        v-if="sendShown && other"
        tier="boring"
        class="composer-send me-1 shrink-0"
        :class="{ 'composer-worded': other.answers }"
        :disabled="otherDisabled || held"
        v-tooltip.top="other.hint"
        :aria-label="other.answers ? t(`chat.composerIntent.hintAnswer`) : t(`chat.composerIntent.hintMessage`)"
        data-composer-other
        @click="emit('other')"
    >
        <Icon :name="other.answers ? `reply` : `send`" class="text-sm" />
        <span v-if="other.answers" class="text-xs">{{ t(`ui.action.answer`) }}</span>
    </Button>
    <!-- Send, split: the press sends now (Enter too), the caret picks when else. A time on the press is when it
         goes: a spent allowance's reopen, or a booking the words came back with. Both halves are the kit's accent
         Button, painted by each look (chat.css gives only the shape); Send anyway wears the warning tone. -->
    <Button
        v-if="sendShown && retimes"
        :ref="holdCaret"
        tier="boring"
        class="composer-send composer-scheduled shrink-0"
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
    <div v-else-if="sendShown" class="flex shrink-0 items-center" :class="{ 'composer-yields': micShares && !scheduledLabel }">
        <Button
            type="submit"
            tier="accent"
            :tone="anyway ? `warning` : undefined"
            class="composer-send"
            :class="{
                'composer-scheduled': scheduledLabel,
                'composer-worded': answers && !scheduledLabel && !held,
                'composer-split-main': caretShown,
                'composer-flash': flashLater,
            }"
            :disabled="sendDisabled || held"
            v-tooltip.top="sendHint"
            :aria-label="
                continueName ??
                (!scheduledLabel
                    ? answers
                        ? t(`chat.composerIntent.hintAnswer`)
                        : t(`ui.action.send`)
                    : scheduledKind === `picked`
                      ? t(`chat.sendLater.scheduleAria`, { when: scheduledWhen ?? scheduledLabel })
                      : t(`chat.composerIntent.scheduleAria`, { when: scheduledLabel }))
            "
        >
            <template v-if="scheduledLabel">
                <Icon :name="scheduledIcon" class="text-xs" />
                <span class="max-w-32 truncate text-xs tabular-nums">{{ scheduledLabel }}</span>
            </template>
            <template v-else>
                <Icon :name="held ? `clock` : answers ? `reply` : `send`" class="text-sm" />
                <span v-if="answers && !held" class="text-xs">{{ t(`ui.action.answer`) }}</span>
            </template>
        </Button>
        <!-- allow(buttons): the caret is the send's own other half, one split press rather than a second step. -->
        <Button
            v-if="caretShown"
            :ref="holdCaret"
            tier="accent"
            :tone="anyway ? `warning` : undefined"
            class="composer-send composer-split-caret"
            :class="{ 'composer-scheduled': scheduledLabel, 'composer-spare': other }"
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
