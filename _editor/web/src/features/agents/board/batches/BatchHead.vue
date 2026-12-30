<!-- The head of a card for work the sandbox does in batches (a backlog, tonight's findings): its glyph in the seat of an agent
     card's mark, its name, and at the right when it goes or how far it is. In a group's panel it opens the row; in Active its
     name opens the batches' chat. -->
<script setup lang="ts">
import { Icon, type IconName } from "@intentic/ui";
import { computed } from "vue";
import type { CardFit } from "../view/boardGrid";

const { icon, title, words, spin = false, folds = false, links = false, fit = `full` } = defineProps<{
    icon: IconName;
    title: string;
    words: string;
    spin?: boolean;
    folds?: boolean;
    links?: boolean;
    fit?: CardFit;
}>();
const open = defineModel<boolean>("open", { default: false });
const emit = defineEmits<{ press: [] }>();

const pressed = computed(() => folds || links);
const said = computed(() => (fit === `tile` ? `${title} · ${words}` : undefined));
const press = (): void => {
    if (folds) {
        open.value = !open.value;
    } else {
        emit(`press`);
    }
};
</script>

<template>
    <component
        :is="pressed ? `button` : `div`"
        :type="pressed ? `button` : undefined"
        :aria-expanded="folds ? open : undefined"
        :aria-label="said"
        v-tooltip.right="said"
        class="group/batch flex w-full min-w-0 items-center gap-2.5 rounded-lg text-left"
        :class="[folds ? `px-3 py-2 transition-colors hover:bg-overlay/40 pointer-coarse:py-3` : ``, fit === `tile` ? `justify-center` : fit === `mini` ? `flex-wrap gap-y-1` : ``]"
        @click="press"
    >
        <span class="flex h-5.5 w-4.5 shrink-0 items-center justify-center">
            <Icon :name="spin ? `spinner` : icon" :spin="spin" class="text-base" :class="spin ? `text-link` : `text-subtle`" />
        </span>
        <template v-if="fit !== `tile`">
            <span class="min-w-0 flex-1 truncate font-semibold text-content" :class="[folds ? `text-xs` : `text-[0.8125rem]`, links ? `underline-offset-2 group-hover/batch:underline` : ``]">{{ title }}</span>
            <span class="shrink-0 text-2xs tabular-nums text-muted">{{ words }}</span>
            <Icon v-if="folds" name="chevron-right" class="shrink-0 text-2xs text-subtle transition-[rotate]" :class="open ? `rotate-90` : ``" aria-hidden="true" />
        </template>
    </component>
</template>
