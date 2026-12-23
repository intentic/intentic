<!-- What the sandbox comes with, folded to one line under what was added to it: two dozen switches nobody chose would bury the few somebody did. The line says how many there are and how many are switched off, which is all a folded list owes; opened, they stand under what each is for, as Browse groups its listings. Open by itself while nothing was added, and otherwise as this browser last left it. -->
<script setup lang="ts">
import { Section } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { storedValue, storeValue } from "../../../../app/storage/browserStorage";
import { sectionsOf } from "../../../extensions/extensionCategories";
import type { ExtensionEntry } from "../../../extensions/useExtensionList";
import ExtensionGrid from "./ExtensionGrid.vue";

const t = useT();

const { entries, manage, alone } = defineProps<{
    entries: readonly ExtensionEntry[];
    manage: boolean;
    /** Nothing stands above it: folded, the page would show nothing at all. */
    alone: boolean;
}>();
const emit = defineEmits<{ toggle: [entry: ExtensionEntry, enabled: boolean]; open: [entry: ExtensionEntry] }>();

// Per browser, like the tab: a habit of the reader's, not a fact about the sandbox.
const KEY = `intentic.extensionsBuiltIn`;
const left = ref(storedValue(KEY));
const open = computed(() => (left.value === `open` || left.value === `folded` ? left.value === `open` : alone));
const flip = (): void => {
    left.value = open.value ? `folded` : `open`;
    storeValue(KEY, left.value);
};

const sections = computed(() => sectionsOf(entries));
const off = computed(() => entries.filter((entry) => !entry.extension.enabled));
const offNames = computed(() => off.value.map((entry) => entry.title).join(`, `));
</script>

<template>
    <Section v-if="entries.length > 0" data-built-in>
        <template #label>
            <button
                type="button"
                class="flex cursor-pointer items-center gap-1.5 transition-colors hover:text-content"
                :aria-expanded="open"
                @click="flip"
            >
                <Icon name="chevron-right" class="text-2xs transition-transform" :class="open ? `rotate-90` : ``" aria-hidden="true" />
                {{ t(`sandbox.extensionsInstalled.builtIn`) }}
                <span class="font-normal text-subtle">{{ entries.length }}</span>
            </button>
        </template>
        <template v-if="off.length > 0" #actions>
            <span v-tooltip.top="offNames" class="text-2xs text-subtle">{{ t(`sandbox.extensionsInstalled.countOff`, { count: off.length }) }}</span>
        </template>
        <div v-if="open" class="flex flex-col gap-4">
            <Section v-for="section in sections" :key="section.id" :label="section.label" density="dense">
                <ExtensionGrid
                    :entries="section.entries"
                    :manage="manage"
                    @toggle="(entry, enabled) => emit(`toggle`, entry, enabled)"
                    @open="(entry) => emit(`open`, entry)"
                />
            </Section>
        </div>
    </Section>
</template>
