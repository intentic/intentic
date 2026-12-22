<!-- How far an agent may go on the phone by itself: minutes it may give in a day, and whether it may tighten the rules. -->
<script setup lang="ts">
import type { PhoneAgentBounds } from "@intentic/sandbox-contract/schemas/phone-rules";
import { Picker, Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed } from "vue";
import { minuteChoices } from "../../models/phone-rules/minuteChoices";
import { minutesWords } from "../../models/phone-rules/phoneRuleWords";

const t = useT();
const { bounds, given, manages } = defineProps<{
    bounds: PhoneAgentBounds;
    /** Minutes given today without whoever manages the phone. */
    given: number;
    manages: boolean;
}>();
const emit = defineEmits<{ write: [bounds: PhoneAgentBounds] }>();

const allowance = (minutes: number): string =>
    minutes === 0 ? t(`phoneRules.agent.none`) : t(`phoneRules.agent.aDay`, { time: minutesWords(minutes) });

const choices = computed(() =>
    [0, ...minuteChoices(bounds.minutesPerDay === 0 ? undefined : bounds.minutesPerDay)].map((minutes) => ({
        value: String(minutes),
        label: allowance(minutes),
    })),
);
const left = computed(() =>
    bounds.minutesPerDay === 0 ? undefined : t(`phoneRules.agent.left`, { time: minutesWords(Math.max(0, bounds.minutesPerDay - given)) }),
);
</script>

<template>
    <RowGroup :label="t(`phoneRules.agent.title`)">
        <Row icon="clock" :title="t(`phoneRules.agent.minutes`)" :description="left">
            <template v-if="!manages" #meta>{{ allowance(bounds.minutesPerDay) }}</template>
            <template v-else #control>
                <Picker
                    variant="ghost"
                    :model-value="String(bounds.minutesPerDay)"
                    :options="choices"
                    :aria-label="t(`phoneRules.agent.minutes`)"
                    @update:model-value="(minutes) => emit(`write`, { ...bounds, minutesPerDay: Number(minutes) })"
                />
            </template>
        </Row>
        <Row v-if="manages || bounds.tighten" icon="lock">
            <template #title
                ><span>{{ t(`phoneRules.agent.tighten`) }}</span></template
            >
            <template v-if="manages" #control>
                <ToggleSwitch
                    :model-value="bounds.tighten"
                    :aria-label="t(`phoneRules.agent.tighten`)"
                    @update:model-value="(tighten: boolean) => emit(`write`, { ...bounds, tighten })"
                />
            </template>
        </Row>
    </RowGroup>
</template>
