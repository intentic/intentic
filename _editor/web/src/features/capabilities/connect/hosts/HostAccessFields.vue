<!-- A connected computer's access as three answers (model/hostAccess.ts), each under a heading of its own: what its
     agents may do, as a posture (HostPosture.vue); whether the sandbox may hear and see its room; whether a person in the
     editor may reach in. In Simple each answer has what it grants under it as chips (HostGrantChips.vue), lit or dim, so
     a press shows its consequence where it is made. Advanced, the Simple | Advanced pill a Tools section carries, draws
     every switch under its answer instead, by the same glyph, with the folders the agents are held to and the
     guardrails' answers for this computer, which save on their own. -->
<script setup lang="ts">
import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { CapabilityField } from "@intentic/extension-manifest";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { Section, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, ref, useId } from "vue";
import { inlineField } from "../../../../models/capabilities/form";
import { deviceSwitchGlyph } from "../../../../models/sandbox/devices/deviceSwitches";
import CapabilityFieldRow from "../../../../parts/capabilities/CapabilityFieldRow.vue";
import FieldHint from "../../../../parts/capabilities/FieldHint.vue";
import DetailSwitch from "../../../../parts/sandbox/DetailSwitch.vue";
import { PAGE_DETAIL, useDetailLevel } from "../../../../parts/sandbox/detailLevel";
import GuardrailItemPicker from "../../../../parts/sandbox/GuardrailItemPicker.vue";
import type { CapabilityForm } from "../../capabilityForm";
import { type HostAccessGroup, hostAccessGroups, rootsLine } from "../../model/hostAccess";
import { matchHostPreset } from "../../model/previews";
import HostAccessExplainer from "./HostAccessExplainer.vue";
import HostGrantChips from "./HostGrantChips.vue";
import HostPosture from "./HostPosture.vue";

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
const paged = inject(PAGE_DETAIL, undefined) !== undefined;

const layout = computed(() => hostAccessGroups(form.mainFields(entry), values));
const preset = computed({
    get: () => matchHostPreset(values) ?? ``,
    set: (key: string) => applyHostPreset(key),
});
const headId = useId();

// The room's and the people's one switch sets all of theirs; it reads on while any of them is, the chips saying which.
const setGroup = (group: HostAccessGroup, on: boolean): void => {
    for (const field of group.switches) {
        values[field.key] = on ? `on` : `off`;
    }
};

// The answer's heading says who acts, so a people's switch drops the "Let people" its catalog label opens with.
const PEOPLE = new Set([`remoteView`, `remoteControl`, `remoteTerminal`]);
const labelOf = (field: CapabilityField): string => (PEOPLE.has(field.key) ? t(`capabilities.hostAccess.short.${field.key}`) : field.label);
const isOn = (field: CapabilityField): boolean => values[field.key] === `on`;
const flip = (field: CapabilityField, on: boolean): void => {
    values[field.key] = on ? `on` : `off`;
    onFieldInput(field);
};

// The folder list reads as one line ("Your home folder"), its box drawn only once pressed or while it holds a problem.
const rootsOpen = ref(false);
const rootsShown = (field: CapabilityField): boolean => rootsOpen.value || fieldAlarm(field) !== undefined;
const rootsValue = computed(() => rootsLine(values[`roots`]) ?? t(`capabilities.hostAccess.homeFolder`));

const adminOn = computed(() => values[`admin`] === `on`);
</script>

<template>
    <!-- Under a page with a Simple | Advanced switch of its own, this section draws none and its heading would stand alone. -->
    <Section :label="paged ? undefined : t(`capabilities.hostAccess.title`)" data-host-access>
        <template v-if="!paged" #actions><DetailSwitch v-model="level" :label="t(`capabilities.hostAccess.title`)" /></template>
        <div class="flex flex-col divide-y divide-line">
            <section
                v-for="group in layout.groups"
                :key="group.key"
                class="flex flex-col gap-3 py-5 first:pt-1 last:pb-1"
                :aria-labelledby="`${headId}-${group.key}`"
                :data-host-access-group="group.key"
            >
                <!-- The answer's heading; the room's and the people's carry their one switch on the same line. -->
                <div class="flex items-center justify-between gap-4">
                    <h4 :id="`${headId}-${group.key}`" class="min-w-0 text-sm font-medium text-content">
                        {{ t(`capabilities.hostAccess.${group.key}`) }}
                        <FieldHint :label="t(`capabilities.hostAccess.${group.key}`)"><HostAccessExplainer :group="group.key" /></FieldHint>
                    </h4>
                    <ToggleSwitch
                        v-if="group.key !== `agents`"
                        class="ui-switch-sm shrink-0"
                        :model-value="group.answer !== `none`"
                        :aria-label="t(`capabilities.hostAccess.${group.key}`)"
                        @update:model-value="(on: boolean) => setGroup(group, on)"
                    />
                </div>
                <HostPosture
                    v-if="group.key === `agents`"
                    v-model="preset"
                    :options="hostPresetOptions"
                    :labelled-by="`${headId}-${group.key}`"
                    @custom="level = `advanced`"
                />

                <!-- Simple: what the answer grants, lit or dim. -->
                <HostGrantChips
                    v-if="!advanced"
                    :switches="group.switches"
                    :values="values"
                    :where="group.key === `agents` ? rootsValue : undefined"
                />

                <!-- Advanced: each switch by the same glyph, with what qualifies it under it. -->
                <div v-else class="flex flex-col gap-2.5">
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
                            <div v-else class="flex items-center gap-3">
                                <Icon name="folder" class="shrink-0 text-sm text-subtle" />
                                <span class="min-w-0 flex-1 text-sm text-content">{{ field.label }}</span>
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
                        <label v-else-if="field.boolean" class="flex items-center gap-3" :data-switch="field.key">
                            <Icon
                                :name="deviceSwitchGlyph(field.key)"
                                class="shrink-0 text-sm"
                                :class="isOn(field) ? `text-accent` : `text-subtle`"
                            />
                            <span class="min-w-0 flex-1 text-sm text-content">
                                {{ labelOf(field) }}
                                <FieldHint v-if="field.hint" :label="labelOf(field)" :text="field.hint" />
                            </span>
                            <ToggleSwitch
                                class="ui-switch-sm shrink-0"
                                :model-value="isOn(field)"
                                :aria-label="labelOf(field)"
                                @update:model-value="(on: boolean) => flip(field, on)"
                            />
                        </label>
                        <!-- What a command here answers (ask, allow, refuse), under the switch that lets commands run at all. -->
                        <div v-if="field.key === `shell` && editing" class="flex flex-col gap-1 pl-7">
                            <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                                <span class="min-w-0 text-xs text-muted">{{ t(`capabilities.deviceGuardrails.commands`) }}</span>
                                <GuardrailItemPicker
                                    use-case="devices.commands"
                                    :item="editing.id"
                                    :from="t(`capabilities.deviceGuardrails.allComputers`)"
                                    :label="t(`capabilities.deviceGuardrails.commands`)"
                                    variant="ghost"
                                />
                            </div>
                            <p class="text-2xs text-subtle">{{ t(`capabilities.deviceGuardrails.note`) }}</p>
                        </div>
                        <!-- Only while the switch is on: with it off, no run as administrator happens here to answer. -->
                        <div
                            v-if="field.key === `admin` && editing && adminOn"
                            class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pl-7"
                        >
                            <span class="min-w-0 text-xs text-muted">{{ t(`capabilities.deviceGuardrails.admin`) }}</span>
                            <GuardrailItemPicker
                                use-case="devices.admin"
                                :item="editing.id"
                                :from="t(`capabilities.deviceGuardrails.allComputers`)"
                                :label="t(`capabilities.deviceGuardrails.admin`)"
                                variant="ghost"
                            />
                        </div>
                    </template>
                </div>
            </section>
            <!-- A switch no group names yet, drawn rather than lost. -->
            <CapabilityFieldRow
                v-for="field in layout.rest"
                :key="field.key"
                class="py-3"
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
