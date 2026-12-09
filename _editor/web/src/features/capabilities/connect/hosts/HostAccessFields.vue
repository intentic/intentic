<!-- A connected computer's access as three answers (model/hostAccess.ts): what its agents may do, Observe or Full
     control; whether the sandbox may hear and see its room; whether a person in the editor may reach in. Simple draws
     only those, and says under one what a hand-tuned mix of its switches allows. Advanced, the same Simple | Advanced
     pair a Tools section carries, draws every switch under the answer it belongs to, with the folders the agents are
     held to and the guardrails' answers for this computer, which save on their own. -->
<script setup lang="ts">
import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { CapabilityField } from "@intentic/extension-manifest";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { SegmentedControl, Section, ui } from "@intentic/ui";
import { formatList } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, ref } from "vue";
import { inlineField } from "../../../../models/capabilities/form";
import CapabilityFieldRow from "../../../../parts/capabilities/CapabilityFieldRow.vue";
import FieldHint from "../../../../parts/capabilities/FieldHint.vue";
import DetailSwitch from "../../../../parts/sandbox/DetailSwitch.vue";
import { useDetailLevel } from "../../../../parts/sandbox/detailLevel";
import GuardrailItemPicker from "../../../../parts/sandbox/GuardrailItemPicker.vue";
import type { CapabilityForm } from "../../capabilityForm";
import { type HostAccessGroup, hostAccessGroups, mixOf, rootsLine } from "../../model/hostAccess";
import { matchHostPreset } from "../../model/previews";

const t = useT();

const { entry, form, editing } = defineProps<{
    entry: CapabilityCatalogEntry;
    form: CapabilityForm;
    /** The connection the form is over; undefined while it adds one, which has no guardrail answers yet. */
    editing: CapabilitySummary | undefined;
}>();

const { values, hostPresetOptions, applyHostPreset, fieldAlarm, fieldQuiet, fieldPlaceholder, onFieldInput, onFieldPaste, finishField } = form;

// One choice for every computer's card, kept in this browser like a Tools section's.
const level = useDetailLevel(`computer-access`);
const advanced = computed(() => level.value === `advanced`);

const layout = computed(() => hostAccessGroups(form.mainFields(entry), values));
const preset = computed(() => matchHostPreset(values) ?? ``);

// The room's and the people's one switch sets all of theirs; it reads on while any of them is, its line saying which.
const setGroup = (group: HostAccessGroup, on: boolean): void => {
    for (const field of group.switches) {
        values[field.key] = on ? `on` : `off`;
    }
};

// The answer's heading says who acts, so a people's switch drops the "Let people" its catalog label opens with.
const PEOPLE = new Set([`remoteView`, `remoteControl`, `remoteTerminal`]);
const shown = (field: CapabilityField): CapabilityField =>
    PEOPLE.has(field.key) ? { ...field, label: t(`capabilities.hostAccess.short.${field.key}`) } : field;

// What a hand-tuned mix allows, said under its answer in Simple, where its switches are not drawn.
const mixLine = (group: HostAccessGroup): string | undefined => {
    const mix = mixOf(group, values);
    return mix === undefined
        ? undefined
        : t(`capabilities.hostAccess.${mix.kind}`, { list: formatList(mix.fields.map((field) => shown(field).label)) });
};
const heldTo = computed(() => rootsLine(values[`roots`]));

// The folder list reads as one line ("Your home folder"), its box drawn only once pressed or while it holds a problem.
const rootsOpen = ref(false);
const rootsShown = (field: CapabilityField): boolean => rootsOpen.value || fieldAlarm(field) !== undefined;
const rootsValue = computed(() => heldTo.value ?? t(`capabilities.hostAccess.homeFolder`));

const adminOn = computed(() => values[`admin`] === `on`);
</script>

<template>
    <Section :label="t(`capabilities.hostAccess.title`)" data-host-access>
        <template #actions><DetailSwitch v-model="level" :label="t(`capabilities.hostAccess.title`)" /></template>
        <div :class="[`flex flex-col`, advanced ? `gap-6` : `gap-4`]">
            <div v-for="group in layout.groups" :key="group.key" class="flex flex-col gap-3" :data-host-access-group="group.key">
                <!-- The answer: a posture for the agents, one switch for the room and one for the people. -->
                <div class="flex items-center justify-between gap-4">
                    <span class="min-w-0">
                        <span class="ui-field-label">{{ t(`capabilities.hostAccess.${group.key}`) }}</span>
                        <FieldHint :label="t(`capabilities.hostAccess.${group.key}`)" :text="t(`capabilities.hostAccess.${group.key}Hint`)" />
                    </span>
                    <SegmentedControl
                        v-if="group.key === `agents`"
                        class="shrink-0"
                        :model-value="preset"
                        :options="hostPresetOptions"
                        @update:model-value="applyHostPreset"
                    />
                    <ToggleSwitch
                        v-else
                        class="ui-switch-sm shrink-0"
                        :model-value="group.answer !== `none`"
                        :aria-label="t(`capabilities.hostAccess.${group.key}`)"
                        @update:model-value="(on: boolean) => setGroup(group, on)"
                    />
                </div>
                <template v-if="!advanced">
                    <p v-if="mixLine(group)" class="-mt-2 text-2xs text-subtle">{{ mixLine(group) }}</p>
                    <p v-if="group.key === `agents` && heldTo" class="-mt-2 text-2xs text-subtle">
                        {{ t(`capabilities.hostAccess.heldTo`, { folders: heldTo }) }}
                    </p>
                </template>
                <!-- Advanced: each switch under its answer. -->
                <div v-else class="flex flex-col gap-3 pl-4">
                    <template v-for="field in group.fields" :key="field.key">
                        <template v-if="field.key === `roots`">
                            <CapabilityFieldRow
                                v-if="rootsShown(field)"
                                :field="field"
                                :values="values"
                                :inline="false"
                                :placeholder="fieldPlaceholder(field)"
                                :alarm="fieldAlarm(field)"
                                @edited="onFieldInput(field)"
                                @pasted="onFieldPaste(field, $event)"
                                @left="finishField(field)"
                            />
                            <div v-else class="flex items-center justify-between gap-4">
                                <span class="ui-field-label min-w-0">{{ field.label }}</span>
                                <button
                                    type="button"
                                    :class="ui.textButton({ tone: `quiet` }, `min-w-0 truncate`)"
                                    :aria-label="`${field.label}: ${rootsValue}`"
                                    @click="rootsOpen = true"
                                >
                                    {{ rootsValue }}
                                </button>
                            </div>
                        </template>
                        <CapabilityFieldRow
                            v-else
                            :field="shown(field)"
                            :values="values"
                            :inline="inlineField(field)"
                            :alarm="fieldAlarm(field)"
                            :quiet="fieldQuiet(field)"
                            @edited="onFieldInput(field)"
                            @left="finishField(field)"
                        />
                        <!-- What a command here answers (ask, allow, refuse), under the switch that lets commands run at all. -->
                        <div v-if="field.key === `shell` && editing" class="flex flex-col gap-1 pl-4">
                            <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                                <span class="ui-field-label min-w-0">{{ t(`capabilities.deviceGuardrails.commands`) }}</span>
                                <GuardrailItemPicker
                                    use-case="devices.commands"
                                    :item="editing.id"
                                    :from="t(`capabilities.deviceGuardrails.allComputers`)"
                                    :label="t(`capabilities.deviceGuardrails.commands`)"
                                />
                            </div>
                            <p class="text-2xs text-subtle">{{ t(`capabilities.deviceGuardrails.note`) }}</p>
                        </div>
                        <!-- Only while the switch is on: with it off, no run as administrator happens here to answer. -->
                        <div
                            v-if="field.key === `admin` && editing && adminOn"
                            class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pl-4"
                        >
                            <span class="ui-field-label min-w-0">{{ t(`capabilities.deviceGuardrails.admin`) }}</span>
                            <GuardrailItemPicker
                                use-case="devices.admin"
                                :item="editing.id"
                                :from="t(`capabilities.deviceGuardrails.allComputers`)"
                                :label="t(`capabilities.deviceGuardrails.admin`)"
                            />
                        </div>
                    </template>
                </div>
            </div>
            <!-- A switch no group names yet, drawn rather than lost. -->
            <CapabilityFieldRow
                v-for="field in layout.rest"
                :key="field.key"
                :field="field"
                :values="values"
                :inline="inlineField(field)"
                :placeholder="fieldPlaceholder(field)"
                :alarm="fieldAlarm(field)"
                :quiet="fieldQuiet(field)"
                @edited="onFieldInput(field)"
                @pasted="onFieldPaste(field, $event)"
                @left="finishField(field)"
            />
        </div>
    </Section>
</template>
