<script setup lang="ts">
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { CEILING_SWITCHES, type ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { BrandMark, Picker } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import MultiPick from "../../../../components/pick/MultiPick.vue";
import type { PickSection } from "../../../../components/pick/multiPick";
import { ceilingExtensions } from "./extensionCeiling";
// `installed` is the sandbox's extension inventory (useExtensions), which the extensions row offers from.
const {
    tools,
    installed,
    disabled = false,
} = defineProps<{ tools: ToolCeiling | undefined; installed: readonly ExtensionSummary[]; disabled?: boolean }>();
const emit = defineEmits<{ change: [tools: ToolCeiling] }>();
const t = useT();
const switches = computed(() => [
    { value: ``, label: t(`sandbox.accessProfiles.noLimit`) },
    { value: `off`, label: t(`sandbox.accessProfiles.unavailable`) },
]);
const files = computed(() => [
    { value: ``, label: t(`sandbox.accessProfiles.noLimit`) },
    ...([`none`, `read`, `write`] as const).map((value) => ({ value, label: t(`sandbox.accessProfiles.files_${value}`) })),
]);
const setFiles = (value: string | undefined): void =>
    emit(`change`, { ...tools, files: value === `none` || value === `read` || value === `write` ? value : undefined });

// Extensions: no limit (every enabled one, stored as nothing), or only the ones ticked. Narrowing starts from none ticked,
// as a reach does (ReachPicker.vue), and nothing ticked stands: no extension's tools or skills at all. A role is narrowed
// here, on the profile holding it, never on its card (docs/architecture/access.md).
const extensionModes = computed(() => [
    { value: ``, label: t(`sandbox.accessProfiles.noLimit`) },
    { value: `some`, label: t(`sandbox.accessProfiles.extensionsSome`) },
]);
const setExtensionMode = (value: string | undefined): void => {
    if ((value === `some`) !== (tools?.extensions !== undefined)) {
        emit(`change`, { ...tools, extensions: value === `some` ? [] : undefined });
    }
};
const offered = computed(() => ceilingExtensions(installed, tools?.extensions));
const byId = computed(() => new Map(offered.value.map((entry) => [entry.id, entry])));
const extensionSections = computed<PickSection[]>(() => [
    {
        key: `extensions`,
        entries: offered.value.map((entry) => ({
            value: entry.id,
            label: entry.name,
            detail: entry.publisher,
            note: entry.absent ? t(`sandbox.accessProfiles.extensionAbsent`) : undefined,
        })),
    },
]);
</script>
<template>
    <div class="flex flex-col gap-3">
        <div class="grid gap-3 sm:grid-cols-2">
            <label class="flex items-center justify-between gap-3 text-sm"
                ><span>{{ t(`sandbox.accessProfiles.files`) }}</span
                ><Picker
                    :model-value="tools?.files ?? ``"
                    :options="files"
                    :disabled="disabled"
                    :aria-label="t(`sandbox.accessProfiles.files`)"
                    variant="input"
                    @update:model-value="setFiles"
            /></label>
            <label v-for="shelf in CEILING_SWITCHES" :key="shelf" class="flex items-center justify-between gap-3 text-sm"
                ><span>{{ t(`sandbox.accessProfiles.${shelf}`) }}</span
                ><Picker
                    :model-value="tools?.[shelf] === false ? `off` : ``"
                    :options="switches"
                    :disabled="disabled"
                    :aria-label="t(`sandbox.accessProfiles.${shelf}`)"
                    variant="input"
                    @update:model-value="emit(`change`, { ...tools, [shelf]: $event === `off` ? false : undefined })"
            /></label>
            <label class="flex items-center justify-between gap-3 text-sm"
                ><span>{{ t(`sandbox.accessProfiles.extensions`) }}</span
                ><Picker
                    :model-value="tools?.extensions === undefined ? `` : `some`"
                    :options="extensionModes"
                    :disabled="disabled"
                    :aria-label="t(`sandbox.accessProfiles.extensions`)"
                    variant="input"
                    @update:model-value="setExtensionMode"
            /></label>
        </div>
        <template v-if="tools?.extensions !== undefined">
            <p v-if="offered.length === 0" class="m-0 text-xs text-subtle">{{ t(`sandbox.accessProfiles.extensionsNoneOffered`) }}</p>
            <MultiPick
                v-else
                :sections="extensionSections"
                :picked="tools.extensions"
                :search-label="t(`sandbox.accessProfiles.extensionsSearch`)"
                :aria-label="t(`sandbox.accessProfiles.extensions`)"
                tally
                :disabled="disabled"
                @change="emit(`change`, { ...tools, extensions: $event })"
            >
                <template #mark="{ value, size }">
                    <BrandMark
                        :size="size"
                        :name="byId.get(value)?.name ?? value"
                        :art="byId.get(value)?.art"
                        :logo="byId.get(value)?.logo"
                        :icon="byId.get(value)?.icon"
                        :idle="byId.get(value)?.absent === true"
                    />
                </template>
            </MultiPick>
        </template>
    </div>
</template>
