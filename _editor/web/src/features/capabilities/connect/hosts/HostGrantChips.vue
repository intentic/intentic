<!-- What one of a computer's answers grants, as a row of chips (GrantChips.vue): each switch by the glyph and the word or
     two the access map draws it with (models/sandbox/devices/deviceSwitches.ts), lit while it is on. Every switch keeps
     its place either way, so pressing Observe or Full control above visibly lights or dims the row. A switch of its own
     is Advanced's. -->
<script setup lang="ts">
import type { CapabilityField } from "@intentic/extension-manifest";
import { computed } from "vue";
import GrantChips from "../../../../components/GrantChips.vue";
import type { GrantChip } from "../../../../models/capabilities/grants";
import { deviceSwitchGlyph, deviceSwitchWord } from "../../../../models/sandbox/devices/deviceSwitches";

const { switches, values, where } = defineProps<{
    switches: readonly CapabilityField[];
    values: Readonly<Record<string, string>>;
    /** The folders the agents are held to, drawn last as a chip of its own: where the lit ones apply. */
    where?: string | undefined;
}>();

const chips = computed<GrantChip[]>(() =>
    switches.map((field) => ({
        key: field.key,
        icon: deviceSwitchGlyph(field.key),
        word: deviceSwitchWord(field.key) ?? field.label,
        on: values[field.key] === `on`,
    })),
);
</script>

<template>
    <GrantChips :chips="chips">
        <li v-if="where" class="inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 px-1 text-xs text-muted" data-grant="roots">
            <Icon name="folder" class="shrink-0" />
            <span class="truncate">{{ where }}</span>
        </li>
    </GrantChips>
</template>
