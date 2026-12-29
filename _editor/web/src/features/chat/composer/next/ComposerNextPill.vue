<!-- WHAT THE NEXT MESSAGE STARTS FROM, on the composer's row beside the Send it is about (composerNext.ts says when it
     shows), and behind its press the ways to go on, each with its size drawn against the others'. -->
<script setup lang="ts">
import { ChoiceRows, formatTokens, Icon, ResponsiveOverlay } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { ComposerNext } from "./composerNext";

const t = useT();

const { next, steered, plain } = defineProps<{
    next: ComposerNext;
    // A picked workflow has the composer: the pill greys with the other setting pills.
    steered: boolean;
    // Plain words: a maker's, with no tokens in them.
    plain: boolean;
}>();

const pill = ref<HTMLElement>();
const open = ref(false);
const picked = computed({ get: () => next.way.value, set: (way) => next.pick(way) });
const sizeOf = (value: string): { readonly text: string | undefined; readonly share: number } => {
    const row = next.rows.value.find((one) => one.value === value);
    return { text: plain || row?.tokens === undefined ? undefined : formatTokens(row.tokens), share: row?.share ?? 0 };
};
const measured = computed(() => next.rows.value.some((row) => row.tokens !== undefined));
</script>

<template>
    <!-- Not composer-glyph: it keeps its words where the other pills drop theirs, since this changes what Send does. A narrow
         row leaves the size to the panel. -->
    <button
        v-if="next.shown.value"
        ref="pill"
        type="button"
        class="composer-ghost h-8 shrink-0 gap-1.5 px-2.5 text-2xs font-medium whitespace-nowrap max-md:h-11 @max-sm:gap-1 @max-sm:px-1"
        :class="{ 'composer-active': next.on.value && !steered, 'composer-steered': steered }"
        :disabled="steered"
        :aria-expanded="open"
        :aria-label="`${t(`chat.nextMessage.title`)}: ${next.label.value}`"
        data-next-message
        v-tooltip.top="open ? undefined : next.hint(plain)"
        @click="open = !open"
    >
        <Icon :name="next.icon.value" class="text-2xs text-link" />
        <span>{{ next.label.value }}</span>
        <span v-if="!plain && next.size.value !== undefined" class="font-normal text-subtle tabular-nums @max-md:hidden">{{ next.size.value }}</span>
    </button>
    <ResponsiveOverlay v-model="open" :anchor="pill" cross="end" titled padded :header="t(`chat.nextMessage.title`)" panel-class="w-88">
        <ChoiceRows v-model="picked" :options="next.rows.value" :label="t(`chat.nextMessage.title`)" across="never" @press="open = false">
            <template v-if="measured" #lead="{ option, on }">
                <span class="flex w-12 flex-col gap-1.5">
                    <span v-if="sizeOf(option.value).text !== undefined" class="text-xs tabular-nums" :class="on ? `text-content` : `text-muted`">{{ sizeOf(option.value).text }}</span>
                    <span class="h-1 w-full overflow-hidden rounded-full bg-content/10">
                        <span class="block h-full min-w-1 rounded-full" :class="on ? `bg-accent` : `bg-content/40`" :style="{ width: `${sizeOf(option.value).share * 100}%` }" />
                    </span>
                </span>
            </template>
        </ChoiceRows>
    </ResponsiveOverlay>
</template>
