<!-- One box for every app failure, shaped and ranked by notice.ts. -->
<script setup lang="ts">
import { computed, useAttrs } from "vue";
import Icon from "../primitives/Icon.vue";
import { type NoticeModel, noticeLook, NOTICE_ICON, type NoticeSize, type NoticeTone } from "./notice.js";
import type { IconName } from "../../icons/iconSets.js";
import { ui } from "../../lib/ui.js";
import { useT } from "../../i18n/index.js";

const {
    of,
    tone,
    size = `md`,
    strip = false,
    dismissLabel = ``,
    retry,
} = defineProps<{
    /** The data case: a failure the app already turned into a sentence. */
    of?: NoticeModel;
    /** The authored case for slot content; ignored when `of` is given, which carries its own tone. */
    tone?: NoticeTone;
    /** Tone already picks the glyph; pass one only when it carries information the tone alone doesn't. `spinner` spins. */
    icon?: IconName;
    size?: NoticeSize;
    /** Laid along a pane's top edge rather than standing in it: full width, square, a rule only underneath. */
    strip?: boolean;
    dismissLabel?: string;
    /** Asks again for what could not be read: what `Await` hands its `#failed`, passed on. */
    retry?: (() => void) | undefined;
}>();
const emit = defineEmits<{ dismiss: [] }>();

const t = useT();
const shown = computed<NoticeTone>(() => of?.tone ?? tone ?? `info`);

// twMerge, not append: caller classes override the box's own; append lets emit order pick the winner instead.
defineOptions({ inheritAttrs: false });
const attrs = useAttrs();
// `#actions`: the view's own buttons after the sentence, wrapping under it in a narrow column.
const slots = defineSlots<{ default?: () => unknown; actions?: () => unknown }>();
// Read at render, not cached: neither attrs nor slots are reactive, and a conditional `#actions` comes and goes.
const look = (): ReturnType<typeof noticeLook> => noticeLook(shown.value, size, slots.actions !== undefined, strip);
const boxClass = (): string => look().box(attrs[`class`] as string | undefined);
// `alert` for tones the user must act on, `status` for the ones they don't (won't interrupt a screen reader); a caller's own wins.
const role = computed(() => (attrs[`role`] as string | undefined) ?? (shown.value === `info` || shown.value === `success` ? `status` : `alert`));
</script>

<template>
    <div v-bind="{ ...attrs, class: undefined }" :class="boxClass()" :role="role">
        <Icon :name="icon ?? NOTICE_ICON[shown]" :spin="icon === `spinner`" :class="look().icon" aria-hidden="true" />
        <div :class="slots.actions ? `flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1` : `contents`">
            <!-- With actions beside it, start from natural width (clamped to 100%) and don't shrink: short lines stay on one row while longer ones wrap actions below without squeezing the sentence or stranding dismiss. -->
            <span class="break-words" :class="slots.actions ? `min-w-0 max-w-full grow shrink-0 basis-auto` : `min-w-0 flex-1`">
                <span v-if="of !== undefined" class="block font-medium">{{ of.title }}</span>
                <!-- The cause, a shade back: evidence a reader may skip; sized down and in the muted ink, not faded, since fading failed contrast. -->
                <!-- `whitespace-pre-line`: a machine's refusal quotes its output line by line, which run together reads as one sentence. -->
                <span v-if="of?.detail !== undefined && of.detail !== ``" class="mt-0.5 block whitespace-pre-line text-2xs text-muted">{{ of.detail }}</span>
                <slot />
            </span>
            <span v-if="slots.actions" class="flex shrink-0 flex-wrap items-center gap-1"><slot name="actions" /></span>
        </div>
        <button v-if="of?.action !== undefined" type="button" :class="ui.textButton({ flush: true }, `shrink-0 font-medium`)" @click="of.action.run()">
            {{ of.action.label }}
        </button>
        <button v-else-if="retry !== undefined" type="button" :class="ui.textButton({ flush: true }, `shrink-0 font-medium`)" @click="retry()">
            {{ t(`ui.action.tryAgain`) }}
        </button>
        <button
            v-if="dismissLabel !== ``"
            type="button"
            :class="ui.iconButton({ size: `xs`, tone: `subtle` }, `-m-0.5`)"
            :aria-label="dismissLabel"
            @click="emit(`dismiss`)"
        >
            <Icon name="times" class="text-2xs" />
        </button>
    </div>
</template>
