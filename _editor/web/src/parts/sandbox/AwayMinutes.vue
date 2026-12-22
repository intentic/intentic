<!-- HOW LONG NOBODY IS AT THE EDITOR BEFORE THE OWNER COUNTS AS AWAY, in minutes (settings `whenAway`, contract
     schemas/when-away.ts): the one editor for it, drawn by the settings group (AgentWhenAway.vue) and the Agents board
     moon's panel (BoardAway.vue). An odd number is taken to the nearest the sandbox accepts, and an emptied box shows the
     kept one again, so it never holds a number the save would refuse. -->
<script setup lang="ts">
import { AWAY_MINUTES_MAX, AWAY_MINUTES_MIN } from "@intentic/sandbox-contract/schemas/when-away";
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const { minutes, disabled = false } = defineProps<{ minutes: number; disabled?: boolean }>();
const emit = defineEmits<{ change: [minutes: number] }>();

const t = useT();

const commit = (event: Event): void => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) {
        return;
    }
    const typed = Number(input.value);
    const next = input.value === `` || !Number.isFinite(typed) ? minutes : Math.min(AWAY_MINUTES_MAX, Math.max(AWAY_MINUTES_MIN, Math.round(typed)));
    // Written back by hand: a value that did not change is one Vue does not repaint.
    input.value = String(next);
    if (next !== minutes) {
        emit(`change`, next);
    }
};
</script>

<template>
    <span class="flex items-center gap-1.5" data-away-minutes>
        <input
            type="number"
            inputmode="numeric"
            :min="AWAY_MINUTES_MIN"
            :max="AWAY_MINUTES_MAX"
            step="5"
            :aria-label="t(`sandbox.agentWhenAway.after`)"
            :class="ui.input({ size: `sm` }, 'w-16 text-right tabular-nums')"
            :value="minutes"
            :disabled="disabled"
            @change="commit"
        />
        <span class="text-xs text-subtle">{{ t(`sandbox.agentWhenAway.minutes`) }}</span>
    </span>
</template>
