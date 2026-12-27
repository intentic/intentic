<!-- How soon an automation hears what its source sends: at once, which keeps the sandbox awake, or within a while, which lets it sleep and wake to look. Drawn only for messages that keep until they are read (mail). -->
<script setup lang="ts">
import { SegmentedControl } from "@intentic/extension-ui";
import { type Automation, type AutomationSummary, mayWait } from "@intentic/sandbox-contract/schemas/automations";
import { computed, ref } from "vue";
import { type AvailableSource, listenerSourceOf } from "../catalog";
import ChoiceList from "./ChoiceList.vue";
import PropertyPopover from "./PropertyPopover.vue";
import PropertyRow from "./PropertyRow.vue";
import { EDITABLE_VALUE } from "./propertyLook";
import { useAutomationPatch } from "./useAutomationPatch";
import { t } from "../i18n.js";

const props = defineProps<{ automation: AutomationSummary; listenerSources: readonly AvailableSource[] }>();

const listens = computed(() => (props.automation.trigger.kind === `listener` ? props.automation.trigger : undefined));
const shown = computed(() => {
    const fires = listens.value;
    return fires !== undefined && mayWait(listenerSourceOf(props.listenerSources, fires.provider, fires.eventType), fires.eventType);
});
const delay = computed(() => listens.value?.maxDelayMinutes);

const said = computed(() => {
    const minutes = delay.value;
    if (minutes === undefined) {
        return t(`reactsProperty.now`);
    }
    return minutes % 60 === 0
        ? t(`reactsProperty.withinHours`, { count: minutes / 60 }, minutes / 60)
        : t(`reactsProperty.withinMinutes`, { count: minutes }, minutes);
});

type Pace = `now` | `wait`;
const CHOICES = computed(() => [
    { value: `now` as const, title: t(`reactsProperty.now`), note: t(`reactsProperty.nowNote`) },
    { value: `wait` as const, title: t(`reactsProperty.wait`), note: t(`reactsProperty.waitNote`) },
]);
const OFFERED = [30, 60, 240, 720];
// One set elsewhere to another length stays pickable, as what it is.
const lengths = computed(() =>
    [...new Set([...OFFERED, ...(delay.value === undefined ? [] : [delay.value])])]
        .toSorted((a, b) => a - b)
        .map((minutes) => ({
            value: String(minutes),
            label: minutes % 60 === 0 ? t(`reactsProperty.hours`, { count: minutes / 60 }) : t(`reactsProperty.minutes`, { count: minutes }),
        })),
);

const anchor = ref<HTMLElement>();
const open = ref(false);
const pace = ref<Pace>(`now`);
const length = ref(String(OFFERED[0]));
const { patch, error, saving } = useAutomationPatch(computed(() => props.automation));

const begin = (): void => {
    pace.value = delay.value === undefined ? `now` : `wait`;
    length.value = String(delay.value ?? OFFERED[0]);
    error.value = undefined;
    open.value = true;
};

const save = async (): Promise<void> => {
    const saved = await patch((stored) => {
        if (stored.trigger.kind !== `listener`) {
            return stored;
        }
        const { maxDelayMinutes: _was, ...trigger } = stored.trigger;
        const next: Automation = { ...stored, trigger: pace.value === `now` ? trigger : { ...trigger, maxDelayMinutes: Number(length.value) } };
        return next;
    });
    if (saved) {
        open.value = false;
    }
};
</script>

<template>
    <PropertyRow v-if="shown" :label="t(`reactsProperty.label`)">
        <button ref="anchor" type="button" data-automation-reacts :class="EDITABLE_VALUE" :aria-label="t(`reactsProperty.change`, { now: said })" @click="begin">
            <span class="text-sm text-content">{{ said }}</span>
            <span class="text-xs text-subtle">{{ delay === undefined ? t(`reactsProperty.nowNote`) : t(`reactsProperty.waitNote`) }}</span>
        </button>

        <PropertyPopover v-model="open" :anchor="anchor" :header="t(`reactsProperty.label`)" :saving="saving" :error="error" @save="save">
            <ChoiceList v-model="pace" :choices="CHOICES" :label="t(`reactsProperty.label`)" />
            <SegmentedControl v-if="pace === `wait`" v-model="length" :options="lengths" class="ml-9 self-start" />
        </PropertyPopover>
    </PropertyRow>
</template>
