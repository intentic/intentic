<!-- A COMPUTER'S FILE LOOKED AT, over the list it was found in: a picture, a recording or a document by the viewer Files draws
     it with, a table as its cells, anything written as its words. The list's other files are an arrow key away. -->
<script setup lang="ts">
import { Button, Code, EmptyState, explorerColorClass, iconForEntry, Markdown, Meter, Modal, Notice, ui } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import SheetGrid from "@intentic/ext-viewers/sheet-grid";
import { computed, useId, useTemplateRef } from "vue";
import type { PickedComputerFile } from "../../models/computer-files/computerFiles";
import { previewPlan, useFilePreview } from "../../models/computer-files/filePreview";
import { resolveFile } from "../../models/workspace/tree/fileType";
import { useViewerComponent } from "../../workbench/views/viewerRegistry";
import { sheetOfDelimited } from "../../models/workspace/viewers/delimitedSheet";

const t = useT();
const titleId = useId();

const { files, picking, ticked } = defineProps<{
    /** The files beside it, in the order they are listed. */
    files: readonly PickedComputerFile[];
    picking: boolean;
    ticked: ReadonlySet<string>;
}>();
/** The file looked at, by its path; undefined is none. */
const at = defineModel<string | undefined>("at", { required: true });
const emit = defineEmits<{
    send: [file: PickedComputerFile, anchor: HTMLElement];
    save: [file: PickedComputerFile];
    tick: [file: PickedComputerFile];
}>();

const open = computed({
    get: () => at.value !== undefined,
    set: (value) => {
        if (!value) {
            at.value = undefined;
        }
    },
});
const index = computed(() => files.findIndex((file) => file.path === at.value));
const file = computed(() => files[index.value]);
const go = (by: number): void => {
    const next = files[index.value + by];
    if (next !== undefined) {
        at.value = next.path;
    }
};

const plan = computed(() => (file.value === undefined ? undefined : previewPlan(file.value)));
const viewer = computed(() => (plan.value?.kind === `viewer` ? plan.value.viewer : undefined));
const component = useViewerComponent(viewer);
const { shown, again } = useFilePreview(file, plan);
const drawn = computed(() => (shown.value.state === `drawn` ? shown.value.content : undefined));
const text = computed(() => (shown.value.state === `words` ? shown.value.text : undefined));
const rows = computed(() =>
    plan.value?.kind === `table` && text.value !== undefined && file.value !== undefined ? sheetOfDelimited(text.value, file.value.name).rows : [],
);
/** Why there is nothing to look at, where that is no failure. */
const blank = computed(() => {
    const kind = shown.value.state === `bytes` ? `bytes` : plan.value?.kind;
    return kind === `empty`
        ? t(`sandbox.computerFiles.emptyFile`)
        : kind === `large`
          ? t(`sandbox.computerFiles.tooLarge`)
          : kind === `bytes`
            ? t(`sandbox.computerFiles.cantShow`)
            : undefined;
});
// How far along a read worth measuring is; a small file is here before a bar could say anything.
const MEASURED_FROM = 2 * 1024 * 1024;
const share = computed(() => {
    const size = file.value?.size ?? 0;
    return shown.value.state === `reading` && size > MEASURED_FROM && viewer.value?.fetch === `blob`
        ? Math.min(1, shown.value.loaded / size)
        : undefined;
});

const LINES = `[counter-reset:file-line] [&_.line]:before:mr-5 [&_.line]:before:inline-block [&_.line]:before:w-7 [&_.line]:before:text-right [&_.line]:before:text-subtle [&_.line]:before:select-none [&_.line]:before:content-[counter(file-line)] [&_.line]:before:[counter-increment:file-line] [&_pre]:rounded-none [&_pre]:border-0 [&_pre]:bg-transparent [&_pre]:px-4 [&_pre]:py-3 [&_pre]:leading-relaxed`;

// Takes the keyboard once the box is up, so the arrows step through the files from the first press; a player's own keys
// are its own.
const root = useTemplateRef<HTMLElement>(`root`);
const onKey = (event: KeyboardEvent): void => {
    if (event.target === root.value && (event.key === `ArrowLeft` || event.key === `ArrowRight`)) {
        go(event.key === `ArrowLeft` ? -1 : 1);
    }
};
</script>

<template>
    <Modal v-model:open="open" size="xl" :chrome="false" :scroll="false" :labelled-by="titleId" @show="root?.focus()">
        <div v-if="file" ref="root" tabindex="-1" class="flex h-[min(82dvh,60rem)] min-h-0 flex-col outline-none" data-file-preview @keydown="onKey">
            <header class="flex shrink-0 items-center gap-1 border-b border-line-subtle py-2 pr-2 pl-4 max-md:flex-wrap">
                <h2 :id="titleId" class="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium text-content">
                    <Icon
                        :name="iconForEntry(file.name, `file`)"
                        class="shrink-0"
                        :class="explorerColorClass(file.name, `file`, false)"
                        aria-hidden="true"
                    />
                    <span class="truncate">{{ file.name }}</span>
                    <span class="shrink-0 text-2xs font-normal text-subtle tabular-nums">{{ formatBytes(file.size) }}</span>
                </h2>
                <div v-if="files.length > 1" class="flex shrink-0 items-center gap-1 max-md:hidden">
                    <button
                        type="button"
                        :class="ui.iconButton({ size: `lg` })"
                        :disabled="index === 0"
                        :aria-label="t(`sandbox.computerFiles.previous`)"
                        v-tooltip.bottom="t(`sandbox.computerFiles.previous`)"
                        @click="go(-1)"
                    >
                        <Icon name="arrow-left" class="text-sm" />
                    </button>
                    <button
                        type="button"
                        :class="ui.iconButton({ size: `lg` })"
                        :disabled="index === files.length - 1"
                        :aria-label="t(`sandbox.computerFiles.next`)"
                        v-tooltip.bottom="t(`sandbox.computerFiles.next`)"
                        @click="go(1)"
                    >
                        <Icon name="arrow-right" class="text-sm" />
                    </button>
                    <span class="mx-1 h-4 w-px bg-line" aria-hidden="true" />
                </div>
                <button
                    v-if="!picking"
                    type="button"
                    :class="ui.iconButton({ size: `lg` })"
                    :aria-label="t(`sandbox.computerFiles.save`)"
                    v-tooltip.bottom="{ title: t(`ui.action.download`), note: t(`sandbox.computerFiles.save`) }"
                    data-preview-save
                    @click="emit(`save`, file)"
                >
                    <Icon name="download" class="text-sm" />
                </button>
                <Button
                    v-if="picking"
                    size="small"
                    :tier="ticked.has(file.path) ? `boring` : `accent`"
                    :label="t(ticked.has(file.path) ? `sandbox.computerFiles.untick` : `sandbox.computerFiles.choose`)"
                    @click="emit(`tick`, file)"
                />
                <Button
                    v-else
                    size="small"
                    tier="accent"
                    :label="t(`sandbox.computerFiles.send`)"
                    data-preview-send
                    @click="(event: MouseEvent) => emit(`send`, file!, event.currentTarget as HTMLElement)"
                />
                <button
                    type="button"
                    :class="ui.iconButton({ size: `lg` })"
                    :aria-label="t(`ui.action.close`)"
                    v-tooltip.bottom="t(`ui.action.close`)"
                    @click="open = false"
                >
                    <Icon name="times" class="text-sm" />
                </button>
            </header>

            <EmptyState v-if="blank !== undefined" class="flex-1" icon="file" :title="blank">
                <template v-if="!picking && plan?.kind !== `empty`" #actions>
                    <Button size="small" tier="boring" :label="t(`sandbox.computerFiles.save`)" @click="emit(`save`, file)" />
                </template>
            </EmptyState>
            <EmptyState v-else-if="shown.state === `failed`" class="flex-1" tone="danger" :title="shown.words">
                <template #actions><Button size="small" tier="boring" :label="t(`ui.action.retry`)" @click="again" /></template>
            </EmptyState>
            <div
                v-else-if="shown.state === `reading` || (drawn && !component)"
                class="flex flex-1 flex-col items-center justify-center gap-3 text-muted"
                role="status"
            >
                <Icon name="spinner" class="text-xl" spin :aria-label="t(`ui.status.loading`)" />
                <Meter v-if="share !== undefined" :value="share" class="w-48" />
            </div>
            <div v-else-if="drawn" class="relative min-h-0 flex-1 overflow-auto bg-canvas">
                <component :is="component" :key="file.path" :path="file.name" v-bind="drawn" @download="emit(`save`, file)" />
            </div>
            <SheetGrid v-else-if="plan?.kind === `table`" :rows="rows" textual class="min-h-0 flex-1" />
            <div v-else class="min-h-0 flex-1 overflow-auto">
                <Markdown v-if="plan?.kind === `prose`" :source="text ?? ``" class="mx-auto max-w-2xl px-6 py-5 break-words" />
                <Code v-else :code="text ?? ``" :lang="resolveFile(file.name, file.size).lang" :copyable="false" :class="LINES" />
                <Notice v-if="shown.state === `words` && shown.cut" class="mx-4 mb-4">{{ t(`sandbox.computerFiles.textCut`) }}</Notice>
            </div>
        </div>
    </Modal>
</template>
