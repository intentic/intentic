<!-- What a connection lets the agent do, as a row of chips: each grant by its glyph and a word or two, lit while it is
     granted and a faint dashed outline while it is not. Every grant keeps its place either way, so a press that changes
     one visibly lights or dims it, and two connections with the same grants draw the same row. Chips carry state, not
     actions. A computer's answers (HostGrantChips.vue) and a phone's pairing (PhoneConnectDialog.vue) draw with it. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import type { GrantChip } from "../models/capabilities/grants";

const t = useT();

defineProps<{ chips: readonly GrantChip[] }>();
</script>

<template>
    <ul class="flex flex-wrap gap-1.5" data-grant-chips>
        <li
            v-for="chip in chips"
            :key="chip.key"
            class="inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors"
            :class="chip.on ? `border-transparent bg-content/8 text-content` : `border-dashed border-line-strong text-subtle`"
            :data-grant="chip.key"
            :data-on="chip.on"
        >
            <Icon :name="chip.icon" class="shrink-0" :class="chip.on ? `text-accent` : `opacity-60`" />
            <span>{{ chip.word }}</span>
            <span v-if="!chip.on" class="sr-only">{{ t(`settings.accessMap.glyph.off`) }}</span>
        </li>
        <slot />
    </ul>
</template>
