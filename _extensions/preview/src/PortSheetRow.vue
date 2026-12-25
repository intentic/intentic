<!-- One port on a phone: its name and what it is for on one row with the one press it is there for, and a tap opens the rest
     in a sheet: the public address once it has one, the facts, the terminal it runs in, and Stop. -->
<script setup lang="ts">
import { type ActionItem, ActionSheet, AddressField, Button, Icon, InfoTable, Row, ui } from "@intentic/extension-ui";
import type { PortSummary } from "@intentic/sandbox-contract/schemas/ports";
import { computed, onMounted, ref } from "vue";
import { ORIGIN_ICONS, portFacts } from "./portWords";
import { t } from "./i18n.js";

const { entry, asked = false, opening = false, busy = false } = defineProps<{
    entry: PortSummary;
    /** A link named this port: its sheet opens with the row. */
    asked?: boolean;
    /** Its preview is on the way. */
    opening?: boolean;
    busy?: boolean;
}>();
const emit = defineEmits<{ preview: []; stop: []; terminal: [session: string] }>();

const sheet = ref(false);
onMounted(() => {
    sheet.value = asked;
});

const serving = computed(() => entry.forwarded || entry.forwardable);
const press = computed(() => (entry.forwarded ? t(`portRow.open`) : t(`portRow.preview`)));

const facts = computed(() => (serving.value ? portFacts(entry) : [[t(`portRow.preview`), t(`portRow.proxyCantReach`)], ...portFacts(entry)]));
const actions = computed((): ActionItem[] => {
    const { session } = entry;
    return [
        ...(serving.value
            ? [{ id: `preview`, label: press.value, icon: `external-link`, disabled: busy || opening, run: () => emit(`preview`) } satisfies ActionItem]
            : []),
        ...(session === undefined
            ? []
            : [{ id: `terminal`, label: t(`portRow.openTerminal`), icon: `terminal`, run: () => emit(`terminal`, session) } satisfies ActionItem]),
        ...(entry.forwarded
            ? [{ id: `stop`, label: t(`portRow.stop`), icon: `stop`, danger: true, disabled: busy, run: () => emit(`stop`) } satisfies ActionItem]
            : []),
    ];
});
</script>

<template>
    <Row :icon="ORIGIN_ICONS[entry.origin]" :title="entry.title" header-button interactive one-line @header-click="sheet = true">
        <template #description>
            <span class="block truncate">
                <span class="font-mono text-content">{{ entry.port }}</span>
                <template v-if="entry.forwarded"> · <span class="text-success">{{ t(`portRow.forwarded`) }}</span></template>
                · {{ entry.purpose }}
            </span>
        </template>
        <template #control>
            <Button v-if="serving" :label="press" size="small" tier="boring" :loading="opening" :disabled="busy" @click="emit(`preview`)" />
            <button type="button" :class="ui.iconButton({ size: `md` })" :aria-label="t(`common.more`)" aria-haspopup="menu" :aria-expanded="sheet" @click="sheet = true">
                <Icon name="ellipsis" />
            </button>
        </template>
    </Row>
    <ActionSheet v-model="sheet" :actions="actions" :header="entry.title">
        <div class="flex flex-col gap-3 px-3 pb-2">
            <div v-if="entry.previewUrl" class="flex flex-col gap-1.5">
                <AddressField
                    :value="entry.previewUrl"
                    openable
                    :share-title="entry.title"
                    :copy-label="t(`sharePreview.copyLink`)"
                    :open-label="t(`portRow.openPortPreviewIn`, { port: entry.port })"
                />
                <span class="flex items-center gap-1 text-2xs text-subtle"><Icon name="globe" class="text-2xs" /> {{ t(`sharePreview.anyoneLinkOpen`) }}</span>
            </div>
            <InfoTable :rows="facts" />
        </div>
    </ActionSheet>
</template>
