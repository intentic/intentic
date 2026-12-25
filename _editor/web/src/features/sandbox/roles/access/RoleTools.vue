<script setup lang="ts">
import type { ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { postureOf, TOOL_POSTURES, type ToolPosture, withPosture } from "../../../../models/sandbox/access/toolShelves";
import { usePageAdvanced } from "../../../../parts/sandbox/pageDetail";
import ToolSwitches from "../../access/profiles/ToolSwitches.vue";
import { postureWord } from "./postureWord";

// A role's tools, opened: Simple asks one of three answers, Advanced each tool by its own switch. A mix of its own has
// no answer among the three, so its switches are drawn in Simple too, and stay for as long as this is open: a press
// that happens to land on one of the three must not take the switches from under the pointer.

const { tools, disabled = false } = defineProps<{ tools: ToolCeiling | undefined; disabled?: boolean }>();
const emit = defineEmits<{ change: [tools: ToolCeiling | undefined] }>();
// A mix is none of the three, so none of them is lit.
const MIX = `mix`;
const t = useT();
const advanced = usePageAdvanced();

const posture = computed(() => postureOf(tools));
const postures = computed((): { value: ToolPosture | typeof MIX; label: string }[] =>
    (Object.keys(TOOL_POSTURES) as ToolPosture[]).map((value) => ({ value, label: postureWord(value) })),
);
const mixed = ref(false);
watch(
    posture,
    (now) => {
        mixed.value ||= now === undefined;
    },
    { immediate: true },
);
</script>

<template>
    <div class="flex flex-col gap-4">
        <SegmentedControl
            wrap
            v-if="!advanced"
            :model-value="posture ?? MIX"
            :options="postures"
            :aria-label="t(`sandbox.accessProfiles.tools`)"
            :class="{ 'pointer-events-none opacity-60': disabled }"
            @update:model-value="(next) => next !== MIX && emit(`change`, withPosture(tools, next))"
        />
        <ToolSwitches v-if="advanced || mixed" :tools="tools" :disabled="disabled" @change="(next) => emit(`change`, next)" />
    </div>
</template>
