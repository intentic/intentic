<script setup lang="ts">
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { BrandMark, SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import MultiPick from "../../../../components/pick/MultiPick.vue";
import type { PickSection } from "../../../../components/pick/multiPick";
import { ceilingExtensions } from "./extensionCeiling";

// WHICH EXTENSIONS' TOOLS AND SKILLS A CEILING LETS THROUGH: every enabled one (stored as nothing), or only the ones
// ticked. Narrowing starts from none ticked, as a reach does (ReachPicker.vue), and nothing ticked stands: no
// extension's tools or skills at all. A role is narrowed here, on the access holding it, never on its card.

const {
    extensions,
    installed,
    disabled = false,
} = defineProps<{
    /** The ids the ceiling names; undefined is every enabled one. */
    extensions: readonly string[] | undefined;
    /** The sandbox's extension inventory (useExtensions), which the list offers from. */
    installed: readonly ExtensionSummary[];
    disabled?: boolean;
}>();
const emit = defineEmits<{ change: [extensions: string[] | undefined] }>();
const t = useT();

const modes = computed(() => [
    { value: `all` as const, label: t(`sandbox.sandboxAccess.reachAll`), icon: `check-circle` as const },
    { value: `some` as const, label: t(`sandbox.sandboxAccess.reachSome`), icon: `lock` as const },
]);
const mode = computed(() => (extensions === undefined ? `all` : `some`));
const setMode = (next: `all` | `some`): void => {
    if (next !== mode.value) {
        emit(`change`, next === `some` ? [] : undefined);
    }
};

const offered = computed(() => ceilingExtensions(installed, extensions));
const byId = computed(() => new Map(offered.value.map((entry) => [entry.id, entry])));
const sections = computed<PickSection[]>(() => [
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
        <SegmentedControl
            wrap
            :model-value="mode"
            :options="modes"
            :aria-label="t(`sandbox.accessProfiles.extensions`)"
            :class="{ 'pointer-events-none opacity-60': disabled }"
            @update:model-value="setMode"
        />
        <template v-if="extensions !== undefined">
            <p v-if="offered.length === 0" class="m-0 text-xs text-subtle">{{ t(`sandbox.accessProfiles.extensionsNoneOffered`) }}</p>
            <MultiPick
                v-else
                :sections="sections"
                :picked="extensions"
                :search-label="t(`sandbox.accessProfiles.extensionsSearch`)"
                :aria-label="t(`sandbox.accessProfiles.extensions`)"
                tally
                :disabled="disabled"
                @change="(next) => emit(`change`, next)"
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
