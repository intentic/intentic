<!-- One file or folder on a computer: what it is, how big, when it last changed, and what can be done with it. -->
<script setup lang="ts">
import type { ComputerEntry } from "@intentic/sandbox-contract/schemas/computer-files";
import { type ActionItem, Checkbox, explorerColorClass, iconForEntry, OverflowActions, Row, ui } from "@intentic/ui";
import { formatBytes, formatDate } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { isOpenable } from "../../models/computer-files/computerFiles";

const t = useT();

const { entry, folder, selecting, ticked, current, actions } = defineProps<{
    entry: ComputerEntry;
    /** Where it is, for a row found by its name rather than listed. */
    folder?: string | undefined;
    /** Files are being ticked: a press on one ticks it. */
    selecting: boolean;
    ticked: boolean;
    /** The one looked at last. */
    current: boolean;
    actions: readonly ActionItem[];
}>();

const emit = defineEmits<{ open: []; tick: [] }>();

const kind = computed(() => (entry.kind === `folder` ? `dir` : `file`));
const openable = computed(() => isOpenable(entry));
const presses = computed(() => entry.closed !== true && entry.kind !== `other`);
const ticks = computed(() => selecting && openable.value);
const size = computed(() => (entry.size === undefined || entry.kind !== `file` ? `` : formatBytes(entry.size)));
const day = computed(() => (entry.modifiedAt === undefined ? `` : formatDate(entry.modifiedAt)));
const press = (): void => {
    if (ticks.value) {
        emit(`tick`);
    } else if (presses.value) {
        emit(`open`);
    }
};
</script>

<template>
    <Row
        :interactive="presses"
        :header-button="presses"
        :selected="ticked || current"
        one-line
        :data-computer-entry="entry.name"
        @header-click="press"
    >
        <template #lead>
            <Checkbox
                v-if="ticks"
                binary
                readonly
                :model-value="ticked"
                tabindex="-1"
                class="pointer-events-none"
                :aria-label="t(`sandbox.computerFiles.tick`, { name: entry.name })"
            />
            <Icon
                :name="entry.closed ? `lock` : iconForEntry(entry.name, kind)"
                class="shrink-0 text-base"
                :class="entry.closed || entry.hidden ? `text-subtle` : explorerColorClass(entry.name, kind, false)"
                aria-hidden="true"
            />
        </template>
        <template #title>
            <span v-tooltip.overflow="entry.name" class="block truncate" :class="entry.closed || entry.hidden ? `text-muted` : ``">{{
                entry.name
            }}</span>
        </template>
        <template v-if="folder" #description>
            <span class="block truncate">{{ folder }}</span>
        </template>
        <template #meta>
            <span class="hidden w-16 text-right text-2xs text-subtle tabular-nums @sm:inline">{{ size }}</span>
            <span class="hidden w-24 text-right text-2xs text-subtle tabular-nums @lg:inline">{{ day }}</span>
        </template>
        <template v-if="!selecting" #control>
            <span class="flex min-w-13 justify-end">
                <OverflowActions
                    v-if="presses && actions.length > 0"
                    :actions="actions"
                    :header="entry.name"
                    :button-class="
                        ui.iconButton({ size: `sm`, tone: `subtle` }, `md:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100`)
                    "
                    icon-class="text-xs"
                />
            </span>
        </template>
    </Row>
</template>
