<!-- What one of a computer's answers grants, as a row of chips: each switch by the glyph and the word or two the access
     map draws it with (models/sandbox/devices/deviceSwitches.ts), lit while it is on and a faint dashed outline while it
     is off. Every switch keeps its place either way, so pressing Observe or Full control above visibly lights or dims
     the row, and two computers with the same grant draw the same row. Chips carry state, not actions: a switch of its own
     is Advanced's. -->
<script setup lang="ts">
import type { CapabilityField } from "@intentic/extension-manifest";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { deviceSwitchGlyph, deviceSwitchWord } from "../../../../models/sandbox/devices/deviceSwitches";

const t = useT();

const { switches, values, where } = defineProps<{
    switches: readonly CapabilityField[];
    values: Readonly<Record<string, string>>;
    /** The folders the agents are held to, drawn last as a chip of its own: where the lit ones apply. */
    where?: string | undefined;
}>();

const chips = computed(() =>
    switches.map((field) => ({
        key: field.key,
        icon: deviceSwitchGlyph(field.key),
        word: deviceSwitchWord(field.key) ?? field.label,
        on: values[field.key] === `on`,
    })),
);
</script>

<template>
    <ul class="flex flex-wrap gap-1.5" data-host-grants>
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
        <li v-if="where" class="inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 px-1 text-xs text-muted" data-grant="roots">
            <Icon name="folder" class="shrink-0" />
            <span class="truncate">{{ where }}</span>
        </li>
    </ul>
</template>
