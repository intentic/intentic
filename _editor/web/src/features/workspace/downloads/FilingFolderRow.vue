<!-- One folder files can go to: what it is for, written where it is read, and why files are only suggested for it. -->
<script setup lang="ts">
import { type FilingFolder, FILING_LINE_MAX } from "@intentic/sandbox-contract/schemas/filing";
import { Picker, Row } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";

const { folder } = defineProps<{ folder: FilingFolder }>();
const emit = defineEmits<{ change: [change: { path: string; line?: string; auto?: boolean }] }>();

const t = useT();
const line = ref(folder.line ?? ``);
watch(
    () => folder.line,
    (next) => (line.value = next ?? ``),
);
const keep = (): void => {
    if (line.value.trim() !== (folder.line ?? ``)) {
        emit(`change`, { path: folder.path, line: line.value.trim() });
    }
};
const undo = (event: KeyboardEvent): void => {
    event.stopPropagation();
    line.value = folder.line ?? ``;
    (event.currentTarget as HTMLElement).blur();
};

const into = computed({
    get: () => (folder.auto === true ? `auto` : `ask`),
    set: (next) => emit(`change`, { path: folder.path, auto: next === `auto` }),
});
const choices = computed(() => [
    { value: `ask`, label: t(`downloads.filing.suggests`), hint: t(`downloads.filing.backedUp`) },
    { value: `auto`, label: t(`downloads.filing.goesIn`) },
]);
</script>

<template>
    <Row :title="folder.path" data-filing-folder>
        <template #description>
            <input
                v-model="line"
                type="text"
                :maxlength="FILING_LINE_MAX"
                class="-mx-1 w-full rounded-sm bg-transparent px-1 text-muted placeholder:text-subtle hover:bg-content/5 focus:bg-content/5 focus:text-content focus:outline-none"
                :placeholder="t(`downloads.filing.lineHere`)"
                :aria-label="`${t(`downloads.filing.lineHere`)} ${folder.path}`"
                :title="folder.holds.join(`\n`)"
                @blur="keep"
                @keydown.enter="($event.currentTarget as HTMLElement).blur()"
                @keydown.esc="undo"
            />
        </template>
        <template v-if="folder.asks !== undefined" #control>
            <span v-if="folder.asks === `published`" class="text-2xs text-subtle">{{ t(`downloads.filing.published`) }}</span>
            <Picker v-else v-model="into" variant="ghost" class="text-2xs font-normal text-muted" :options="choices" :aria-label="folder.path" />
        </template>
    </Row>
</template>
