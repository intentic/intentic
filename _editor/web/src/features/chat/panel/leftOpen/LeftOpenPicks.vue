<!-- The answers one press gives to a thing the last reply asked or offered, on one tray, and at its end the way to say it in words. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import type { VNode } from "vue";
import type { IconName } from "@intentic/ui";
import { type LeftPick, pickWord } from "./leftAnswers";

// ONE CONTROL A ROW: four loose buttons beside each of five questions were twenty things to look at, none in line with
// the one above it. On a tray they are one, every row's the same width in the same column, so the picked ones read down it.

const { writing = undefined, glyph = `pencil` } = defineProps<{
    picks: readonly LeftPick[];
    picked: LeftPick | undefined;
    label: string;
    /** The field for the reader's own words: up, put away, or not this tray's to raise. */
    writing?: boolean | undefined;
    /** Its own: a key where what is wanted is a secret. */
    glyph?: IconName;
}>();
const emit = defineEmits<{ pick: [LeftPick]; write: [] }>();
defineSlots<{ default?: () => VNode[] | undefined }>();

const t = useT();
const segment = (on: boolean): string =>
    `flex min-h-6 cursor-pointer items-center justify-center rounded-md text-2xs whitespace-nowrap transition-colors pointer-coarse:min-h-10 ${on ? `ui-segment-on` : `text-muted hover:text-content`}`;
</script>

<template>
    <div class="flex items-stretch rounded-lg bg-content/5 p-0.5" role="group" :aria-label="label">
        <!-- Words are the answer: their field, and the picks after it. -->
        <slot />
        <button
            v-for="pick in picks"
            :key="pick"
            type="button"
            class="px-2 @md:px-2.5"
            :class="[segment(pick === picked), $slots[`default`] ? `shrink-0` : `flex-auto`]"
            :aria-pressed="pick === picked"
            @click="emit(`pick`, pick)"
        >
            {{ pickWord(pick) }}
        </button>
        <button
            v-if="writing !== undefined"
            type="button"
            class="w-7 shrink-0 pointer-coarse:w-11"
            :class="segment(writing)"
            :aria-expanded="writing"
            :aria-label="glyph === `key` ? t(`chat.answer.asSecret`) : t(`chat.chatLeftOpen.ownWords`)"
            v-tooltip.top="glyph === `key` ? t(`chat.answer.asSecretTip`) : t(`chat.chatLeftOpen.ownWordsTip`)"
            @click="emit(`write`)"
        >
            <Icon :name="glyph" class="text-2xs" />
        </button>
    </div>
</template>
