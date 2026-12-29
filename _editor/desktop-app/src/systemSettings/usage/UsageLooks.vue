<script setup lang="ts">
import type { IntenticOsUsage } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import { DisclosureRow, RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { looks, readLook } from "../../device/intenticOs/usage/usage";
import { familyOf, type Names } from "../../device/intenticOs/usage/usageParts";
import { nameOfMoment, nameOfPart } from "./usageWords";

// THE CLOSER LOOKS: when something strayed far from its own week, the system wrote down everything that ran for ten
// seconds. A line says when and why, and opens what it wrote, as it wrote it: for whoever looks into it, not to be read at
// a glance.

const t = useT();
const { captures, names, now } = defineProps<{ captures: IntenticOsUsage[`captures`]; names: Names; now: number }>();

const FIRST = 3;
const all = ref(false);
const sorted = computed(() => [...captures].sort((one, other) => other.at - one.at));
const shown = computed(() => (all.value || sorted.value.length <= FIRST + 1 ? sorted.value : sorted.value.slice(0, FIRST)));

/** Which part it was about, by the name its line in the list has. */
const aboutOf = (part: string | undefined): string | undefined => {
    if (part === undefined) {
        return undefined;
    }
    const family = familyOf(part, names);
    return family === `sandbox` ? names[part] : family === `system` ? nameOfPart(t, part) : t(`desktop.os.usage.family.${family}`);
};

const open = ref<number | undefined>(undefined);
const toggle = (at: number, isOpen: boolean): void => {
    open.value = isOpen ? at : undefined;
    if (isOpen) {
        void readLook(at);
    }
};
</script>

<template>
    <RowGroup :label="t(`desktop.os.usage.looks`)">
        <DisclosureRow
            v-for="look in shown"
            :key="look.at"
            body="drawer"
            :open="open === look.at"
            :title="t(`desktop.os.usage.why.${look.why}`)"
            :description="aboutOf(look.part)"
            :data-look="look.at"
            @update:open="(isOpen) => toggle(look.at, isOpen)"
        >
            <template #meta>{{ nameOfMoment(t, look.at, now) }}</template>
            <template #below>
                <pre
                    v-if="looks.get(look.at)?.text !== undefined"
                    tabindex="0"
                    :aria-label="t(`desktop.os.usage.why.${look.why}`)"
                    class="ui-softscroll max-h-80 overflow-auto font-mono text-2xs leading-relaxed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary-500"
                    >{{ looks.get(look.at)?.text }}</pre
                >
                <p v-else-if="looks.get(look.at)?.error !== undefined" class="text-xs">
                    <span class="block">{{ t(`desktop.os.usage.didntReadLook`) }}</span>
                    <span class="mt-0.5 block font-mono text-2xs break-words text-muted">{{ looks.get(look.at)?.error }}</span>
                </p>
                <p v-else class="text-xs text-muted">{{ t(`desktop.os.usage.readingLook`) }}</p>
            </template>
        </DisclosureRow>
        <RowNote v-if="shown.length < sorted.length" variant="action" icon="chevron-down" @click="all = true">
            {{ t(`desktop.os.usage.more`, { count: sorted.length - shown.length }, sorted.length - shown.length) }}
        </RowNote>
    </RowGroup>
</template>
