<!-- Prose to decide on, whole up to a screenful; a longer one folds under a fade and says how to read the rest. -->
<script setup lang="ts">
import { Icon, Markdown, ui } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { LONG_POST } from "./postText";
import { t } from "./i18n.js";

const { source, fine = false } = defineProps<{
    source: string;
    /** A size down, for what is read past rather than decided on. */
    fine?: boolean;
}>();

const foldable = computed(() => source.length > LONG_POST);
const expanded = ref(false);
</script>

<template>
    <div>
        <div class="relative" :class="foldable && !expanded ? `max-h-80 overflow-hidden` : ``">
            <Markdown :source="source" :style="fine ? `--prose-measure: 72ch; --prose-size: 0.8125rem; --prose-code: 0.75rem` : `--prose-measure: 72ch`" />
            <!-- The fade is what says "there is more": a hard cut mid-sentence reads as a rendering bug. -->
            <div v-if="foldable && !expanded" class="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-linear-to-t from-card to-transparent"></div>
        </div>
        <button v-if="foldable" type="button" :class="ui.textButton({ tone: `quiet` }, `mt-1`)" :aria-expanded="expanded" @click="expanded = !expanded">
            {{ expanded ? t(`postBody.showLess`) : t(`postBody.showAll`) }}
            <Icon :name="expanded ? `chevron-up` : `chevron-down`" class="text-2xs" />
        </button>
    </div>
</template>
