<script setup lang="ts">
import { CEILING_SWITCHES, type ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { SegmentedControl, ToggleSwitch } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { SWITCH_GLYPHS, withShelves } from "../../../../models/sandbox/access/toolShelves";

// EVERY SHELF OF A TOOL CEILING, one press each: how far it goes with files, then a switch per tool, each with the glyph
// it is read by (toolShelves.ts). A shelf is on until somebody turns it off, so nothing here says "no limit".

const { tools, disabled = false } = defineProps<{ tools: ToolCeiling | undefined; disabled?: boolean }>();
const emit = defineEmits<{ change: [tools: ToolCeiling | undefined] }>();
const t = useT();

const files = computed(() => ([`none`, `read`, `write`] as const).map((value) => ({ value, label: t(`sandbox.accessProfiles.files_${value}`) })));
const set = (change: ToolCeiling): void => emit(`change`, withShelves(tools, change));
</script>

<template>
    <div class="@container flex flex-col gap-3">
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span class="flex flex-1 basis-28 items-center gap-2.5 text-sm text-content">
                <Icon name="file" class="shrink-0 text-muted" />{{ t(`sandbox.accessProfiles.files`) }}
            </span>
            <SegmentedControl
                wrap
                :model-value="tools?.files ?? `write`"
                :options="files"
                :aria-label="t(`sandbox.accessProfiles.files`)"
                :class="{ 'pointer-events-none opacity-60': disabled }"
                @update:model-value="(value) => set({ files: value })"
            />
        </div>
        <div class="grid gap-x-10 gap-y-1 @lg:grid-cols-2">
            <label v-for="shelf in CEILING_SWITCHES" :key="shelf" class="flex min-h-9 items-center gap-2.5 text-sm">
                <Icon :name="SWITCH_GLYPHS[shelf]" class="shrink-0" :class="tools?.[shelf] === false ? `text-subtle opacity-35` : `text-muted`" />
                <span class="min-w-0 flex-1 truncate" :class="tools?.[shelf] === false ? `text-muted` : `text-content`">{{
                    t(`sandbox.accessProfiles.${shelf}`)
                }}</span>
                <ToggleSwitch
                    :model-value="tools?.[shelf] !== false"
                    :disabled="disabled"
                    @update:model-value="(on: boolean) => set({ [shelf]: on ? undefined : false })"
                />
            </label>
        </div>
    </div>
</template>
