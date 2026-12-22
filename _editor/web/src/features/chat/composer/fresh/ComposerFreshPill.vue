<!-- WHETHER THE NEXT MESSAGE STARTS THIS CHAT FRESH, on the composer's row beside the Send it changes (composerFresh.ts says
     when it is offered). A switch, off until pressed or until Carry on turns it on; the message that carries it spends it. -->
<script setup lang="ts">
import { formatTokens, Icon, type Tip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { ComposerFresh } from "./composerFresh";

const t = useT();

const { fresh, steered, plain } = defineProps<{
    fresh: ComposerFresh;
    // A picked workflow has the composer: the switch greys with the other setting pills.
    steered: boolean;
    // Plain words: a maker's or a guest's, with no tokens in them.
    plain: boolean;
}>();

const hint = computed((): Tip => {
    const tokens = fresh.tokens.value;
    return {
        title: t(`chat.composerFreshPill.label`),
        rows:
            plain || tokens === undefined
                ? undefined
                : [{ label: t(`chat.composerFreshPill.leaves`), value: t(`agents.promptCache.tokens`, { tokens: formatTokens(tokens) }) }],
        note: t(`chat.composerFreshPill.note`),
    };
});
</script>

<template>
    <!-- Not composer-glyph: it keeps its words where the other pills drop theirs, since a refresh glyph alone reads as a
         reload, and this changes what Send does. A row too narrow for them scrolls its chips. -->
    <button
        v-if="fresh.shown.value"
        type="button"
        class="composer-ghost h-8 shrink-0 gap-1.5 px-2.5 text-2xs font-medium whitespace-nowrap max-md:h-11"
        :class="{ 'composer-active': fresh.on.value && !steered, 'composer-steered': steered }"
        :disabled="steered"
        :aria-pressed="fresh.on.value"
        :aria-label="t(`chat.composerFreshPill.label`)"
        data-start-fresh
        v-tooltip.top="hint"
        @click="fresh.toggle()"
    >
        <Icon name="refresh" class="text-2xs text-link" />
        <span>{{ t(`chat.composerFreshPill.label`) }}</span>
    </button>
</template>
