<!-- One control in the composer's settings menu (ComposerMoreMenu): what it is and what it is set to. Set to something other
     than its default, its value is lit, and an × puts the default back where the press opens a picker. -->
<script setup lang="ts">
import { FACE_SIZES, Icon, RoleFace, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { ComposerMoreRow } from "../composerMore";
import type { SetControl } from "./setControl";

const t = useT();

const { row, set } = defineProps<{
    row: ComposerMoreRow;
    set?: SetControl;
    /** A picked workflow decides this instead of the chat. */
    off: boolean;
    /** Some row in the menu ends in an ×: every other one keeps its seat, so the values stand in one column. */
    seat: boolean;
}>();
const emit = defineEmits<{ press: []; clear: [] }>();

const pressable = computed(() => set === undefined || set.press !== undefined);
const tone = computed(() => (set === undefined ? `text-subtle` : `text-link`));
const clear = computed(() => (set?.press === `turnBack` ? undefined : set?.clear));
</script>

<template>
    <div class="flex items-center rounded-lg" :class="{ 'ui-row-select': pressable, 'composer-steered': off }" :data-row="row.key" :data-set="set && row.key">
        <component
            :is="pressable ? `button` : `div`"
            :type="pressable ? `button` : undefined"
            class="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-2.5 text-left text-sm max-md:py-3 md:text-xs"
            :class="seat ? (clear === undefined ? `pr-8` : `pr-1`) : `pr-2.5`"
            :disabled="pressable ? off : undefined"
            @click="pressable && emit(`press`)"
        >
            <!-- A face needs more than a glyph's size to read: it spreads into the room around its seat, and its label keeps the column. -->
            <RoleFace v-if="set?.face !== undefined" :role="set.face" :size="FACE_SIZES.pill" class="-m-1" />
            <Icon v-else :name="row.icon" :spin="set?.spin" class="shrink-0 text-xs" :class="set?.failed ? `text-danger` : `text-subtle`" />
            <span class="flex min-w-0 flex-1 items-baseline gap-2">
                <span class="shrink-0 text-content">{{ row.label }}</span>
                <Icon
                    v-if="row.locked"
                    name="lock"
                    class="-mr-1 ml-auto shrink-0 text-[0.6rem]"
                    :class="tone"
                    :aria-label="t(`chat.chatPlacementMenu.fixedAria`)"
                />
                <span class="min-w-0 truncate text-2xs" :class="[tone, { 'ml-auto': !row.locked }]">{{ row.value }}</span>
            </span>
        </component>
        <button
            v-if="clear !== undefined"
            type="button"
            :class="ui.iconButton({ size: `sm`, round: true }, `mr-1`)"
            :disabled="off || clear.disabled"
            :aria-label="clear.label"
            v-tooltip.top="clear.tip ?? clear.label"
            @click="emit(`clear`)"
        >
            <Icon name="times" class="text-3xs" />
        </button>
    </div>
</template>
