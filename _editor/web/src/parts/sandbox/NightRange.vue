<!-- A NIGHT'S HOURS AS TWO TIMES, from – to, on the sandbox's clock (settings `nightHours`, contract schemas/night-hours.ts):
     the one editor for them, drawn by the night hours settings group (AgentNightHours.vue) and the Agents board moon's
     panel (BoardNight.vue), so the two never spell the same field twice. Each field says its change on its own; a cleared
     or half-typed one says nothing and shows the kept time again. -->
<script setup lang="ts">
import { ClockTimeSchema, type NightHours } from "@intentic/sandbox-contract/schemas/night-hours";
import { useT } from "@intentic/ui/i18n";

type NightWindow = Pick<NightHours, `from` | `to`>;

const props = defineProps<{ hours: NightWindow; disabled?: boolean }>();
const emit = defineEmits<{ change: [change: Partial<NightWindow>] }>();

const t = useT();

const setTime =
    (key: keyof NightWindow) =>
    (event: Event): void => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement)) {
            return;
        }
        const time = ClockTimeSchema.safeParse(input.value);
        if (!time.success) {
            input.value = props.hours[key];
            return;
        }
        if (time.data !== props.hours[key]) {
            emit(`change`, { [key]: time.data });
        }
    };
const setFrom = setTime(`from`);
const setTo = setTime(`to`);
</script>

<template>
    <span class="flex items-center gap-1.5" data-night-range>
        <input
            type="time"
            step="300"
            :aria-label="t(`sandbox.agentNightHours.from`)"
            class="ui-field-box ui-field-sm w-28"
            :value="hours.from"
            :disabled="disabled"
            @change="setFrom"
        />
        <span class="text-muted" aria-hidden="true">–</span>
        <input
            type="time"
            step="300"
            :aria-label="t(`sandbox.agentNightHours.to`)"
            class="ui-field-box ui-field-sm w-28"
            :value="hours.to"
            :disabled="disabled"
            @change="setTo"
        />
    </span>
</template>
