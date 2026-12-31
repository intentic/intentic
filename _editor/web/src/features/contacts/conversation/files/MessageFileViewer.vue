<script setup lang="ts">
import { Code, EmptyState, explorerColorClass, iconForEntry, Markdown, Modal, Notice, ui, useCopied, useLatest } from "@intentic/ui";
import { extensionOf } from "@intentic/ui/file-format";
import { formatBytes, formatCount } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, shallowRef, useId, useTemplateRef, watch } from "vue";
import { useMessageBytes } from "../../../../models/contacts/rich/messageBytes";
import { messageDecorator } from "../../../../models/contacts/rich/messageMarkdown";
import { figureColumns, type FileLook, leadOf, type MessageFile, readsAsText } from "../../../../models/contacts/rich/messageFiles";
import { useSaveFile } from "../../../../models/contacts/rich/messageSaves";
import { messageSend } from "../../../../models/send-to/messageFiles";
import { resolveFile } from "../../../../models/workspace/tree/fileType";
import { renderViewerForExtension, useViewerComponent } from "../../../../workbench/views/viewerRegistry";
import { sheetOfDelimited } from "../../../../models/workspace/viewers/delimitedSheet";
import { useFileWords } from "./useFileWords";

// A MESSAGE'S FILE, WHOLE, over the page it was sent on: text with its lines numbered and coloured, a table with its
// header held while its rows scroll, markdown as prose, and a document drawn by the viewer Files draws it with. The
// message's other files that open are one press or an arrow key away, as its pictures are. What cannot be drawn after
// all says so, with the way to save it.

export interface ViewedFile extends MessageFile {
    readonly look: FileLook;
}

const props = defineProps<{ message: string; files: readonly ViewedFile[] }>();
const open = defineModel<boolean>("open", { required: true });
/** The file it stands at, by name; one the message does not carry stands at the first. */
const at = defineModel<string | undefined>("at", { required: true });

const t = useT();
const titleId = useId();

const index = computed(() =>
    Math.max(
        0,
        props.files.findIndex((file) => file.name === at.value),
    ),
);
const file = computed(() => props.files[index.value]);
const go = (by: number): void => {
    const next = props.files[index.value + by];
    if (next !== undefined) {
        at.value = next.name;
    }
};

const words = useFileWords(
    () => props.message,
    () => file.value,
    () => open.value && file.value !== undefined && readsAsText(file.value.look),
);
const text = computed(() => (words.value.state === `read` ? words.value.text : undefined));

// Rows drawn of a table: past these a grid this size is Files' to scroll, and the file is there to save.
const ROWS = 2000;
const rows = computed(() => (file.value?.look === `table` && text.value !== undefined ? sheetOfDelimited(text.value, file.value.name).rows : []));
const figures = computed(() => figureColumns(rows.value));
const decorate = messageDecorator();

const extent = computed(() => {
    if (file.value === undefined) {
        return ``;
    }
    const size = formatBytes(file.value.size);
    if (text.value === undefined || file.value.look === `prose`) {
        return size;
    }
    const count = file.value.look === `table` ? Math.max(0, rows.value.length - 1) : leadOf(text.value, 0).total;
    const counted = file.value.look === `table` ? t(`sandbox.contacts.files.rows`, { count: formatCount(count) }, count) : t(`workspace.fileRefPeek.lines`, { count: formatCount(count) }, count);
    return `${counted} · ${size}`;
});

// A document's bytes for its viewer, which takes them whole or as text.
const bytes = useMessageBytes();
const viewer = computed(() => (file.value?.look === `document` ? renderViewerForExtension(extensionOf(file.value.name)) : undefined));
const component = useViewerComponent(viewer);
const content = shallowRef<{ readonly blob: Blob } | { readonly text: string }>();
const failed = shallowRef(false);
const latest = useLatest();
watch(
    [open, () => file.value?.name],
    async ([opened, name]) => {
        const isLatest = latest();
        const reads = viewer.value?.fetch;
        content.value = undefined;
        failed.value = false;
        if (!opened || name === undefined || reads === undefined) {
            return;
        }
        try {
            const blob = await bytes.read(props.message, name);
            const next = reads === `text` ? { text: await blob.text() } : { blob };
            if (isLatest()) {
                content.value = next;
            }
        } catch {
            if (isLatest()) {
                failed.value = true;
            }
        }
    },
    { immediate: true },
);
// The code surface without its own frame, since the dialog is one, and its lines counted beside it.
const LINES = `[counter-reset:file-line] [&_.line]:before:mr-5 [&_.line]:before:inline-block [&_.line]:before:w-7 [&_.line]:before:text-right [&_.line]:before:text-subtle [&_.line]:before:select-none [&_.line]:before:content-[counter(file-line)] [&_.line]:before:[counter-increment:file-line] [&_pre]:rounded-none [&_pre]:border-0 [&_pre]:bg-transparent [&_pre]:px-4 [&_pre]:py-3 [&_pre]:leading-relaxed`;
const undrawn = computed(() => failed.value || words.value.state === `none`);

// One frame for all a message's files, so the arrows stay under the pointer as it steps through them; a file on its own
// has the width it reads best at.
const size = computed(() => {
    if (props.files.some((each) => each.look === `document`)) {
        return `full`;
    }
    return props.files.length > 1 || file.value?.look === `table` ? `xl` : `lg`;
});
const height = computed(() => {
    if (size.value === `full`) {
        return ``;
    }
    return props.files.length > 1 ? `h-[min(80dvh,56rem)]` : `max-h-[min(80dvh,56rem)]`;
});

const { copied, copy } = useCopied();
const send = computed(() => (file.value === undefined ? undefined : messageSend(props.message, [file.value])));
const { save, saving, failure } = useSaveFile(() => props.message);
// Takes the keyboard once the box is up, so the arrows step through the files from the first press.
const root = useTemplateRef<HTMLElement>(`root`);
const onKey = (event: KeyboardEvent): void => {
    if (event.key === `ArrowLeft` || event.key === `ArrowRight`) {
        go(event.key === `ArrowLeft` ? -1 : 1);
    }
};
</script>

<template>
    <Modal v-model:open="open" :size="size" :chrome="false" :scroll="false" :labelled-by="titleId" @show="root?.focus()">
        <div v-if="file" ref="root" tabindex="-1" class="flex min-h-0 flex-1 flex-col outline-none" :class="height" data-file-viewer @keydown="onKey">
            <header class="flex shrink-0 items-center gap-1 border-b border-line-subtle py-2 pr-2 pl-4 max-md:flex-wrap">
                <h2 :id="titleId" class="flex min-w-0 flex-1 items-baseline gap-2 text-sm font-medium text-content">
                    <Icon :name="iconForEntry(file.name, `file`)" class="shrink-0" :class="explorerColorClass(file.name, `file`, false)" />
                    <span class="truncate">{{ file.name }}</span>
                    <span class="shrink-0 text-2xs font-normal text-subtle tabular-nums">{{ extent }}</span>
                </h2>
                <!-- On a phone a line of their own under the name, which beside them was two letters long. -->
                <div v-if="files.length > 1" class="flex shrink-0 items-center gap-1 max-md:order-last max-md:basis-full max-md:justify-between" data-viewer-steps>
                    <button type="button" :class="ui.iconButton({ size: `lg` })" :disabled="index === 0" :aria-label="t(`sandbox.contacts.files.previous`)" v-tooltip.bottom="t(`sandbox.contacts.files.previous`)" @click="go(-1)">
                        <Icon name="arrow-left" class="text-sm" />
                    </button>
                    <span class="text-2xs text-subtle tabular-nums">{{ t(`chat.pictureViewer.position`, { index: index + 1, total: files.length }) }}</span>
                    <button type="button" :class="ui.iconButton({ size: `lg` })" :disabled="index === files.length - 1" :aria-label="t(`sandbox.contacts.files.next`)" v-tooltip.bottom="t(`sandbox.contacts.files.next`)" @click="go(1)">
                        <Icon name="arrow-right" class="text-sm" />
                    </button>
                    <span class="mx-1 h-4 w-px bg-line max-md:hidden" aria-hidden="true" />
                </div>
                <button
                    v-if="text"
                    type="button"
                    :class="ui.iconButton({ size: `lg` })"
                    :aria-label="t(`ui.action.copy`)"
                    v-tooltip.bottom="copied ? t(`ui.action.copied`) : t(`ui.action.copy`)"
                    data-viewer-copy
                    @click="copy(text, $event.currentTarget as HTMLElement)"
                >
                    <Icon :name="copied ? `check` : `copy`" class="text-sm" :class="copied ? `text-success` : ``" />
                </button>
                <button v-if="send" type="button" :class="ui.iconButton({ size: `lg` })" :aria-label="`${t(`sendTo.title`)} ${file.name}`" v-tooltip.bottom="t(`sendTo.title`)" @click="send($event.currentTarget as HTMLElement)">
                    <Icon name="send" class="text-sm" />
                </button>
                <button type="button" :class="ui.iconButton({ size: `lg` })" :aria-label="t(`sandbox.contacts.thread.download`, { name: file.name })" v-tooltip.bottom="t(`chat.pictureViewer.download`)" data-viewer-download :disabled="saving(file.name)" @click="save(file.name)">
                    <Icon :name="saving(file.name) ? `spinner` : `download`" :spin="saving(file.name)" class="text-sm" />
                </button>
                <button type="button" :class="ui.iconButton({ size: `lg` })" :aria-label="t(`chat.pictureViewer.close`)" v-tooltip.bottom="t(`chat.pictureViewer.close`)" data-viewer-close @click="open = false">
                    <Icon name="times" class="text-sm" />
                </button>
            </header>
            <Notice v-if="failure" :of="failure" class="mx-4 mt-3 shrink-0" />
            <EmptyState v-if="undrawn" class="flex-1 py-16" icon="file" :title="t(`sandbox.contacts.files.cantShow`)" />
            <div v-else-if="file.look === `document`" class="relative min-h-0 flex-1 overflow-auto bg-canvas">
                <component :is="component" v-if="component && content" :path="file.name" v-bind="content" @download="save(file.name)" />
                <span v-else class="absolute inset-0 flex items-center justify-center text-muted"><Icon name="spinner" class="text-xl" spin /></span>
            </div>
            <div v-else-if="text === undefined" class="flex min-h-40 flex-1 items-center justify-center text-muted"><Icon name="spinner" spin /></div>
            <div v-else-if="file.look === `table`" class="min-h-0 flex-1 overflow-auto">
                <table class="w-full border-separate border-spacing-0 text-xs tabular-nums">
                    <thead>
                        <tr>
                            <th
                                v-for="(cell, column) in rows[0]"
                                :key="column"
                                scope="col"
                                class="sticky top-0 border-b border-line bg-card px-4 py-2 font-medium whitespace-nowrap text-muted"
                                :class="figures[column] ? `text-right` : `text-left`"
                            >
                                {{ cell }}
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="(row, line) in rows.slice(1, ROWS)" :key="line" class="hover:bg-overlay">
                            <td v-for="(cell, column) in row" :key="column" class="border-b border-line-subtle px-4 py-1.5 whitespace-nowrap text-content" :class="figures[column] ? `text-right` : `text-left`">{{ cell }}</td>
                        </tr>
                    </tbody>
                </table>
            </div>
            <div v-else-if="file.look === `prose`" class="min-h-0 flex-1 overflow-auto px-6 py-5">
                <Markdown :source="text" :decorate="decorate" class="mx-auto max-w-2xl break-words" />
            </div>
            <div v-else class="min-h-0 flex-1 overflow-auto" data-file-text>
                <Code :code="text" :lang="resolveFile(file.name, file.size).lang" :copyable="false" :class="LINES" />
            </div>
        </div>
    </Modal>
</template>
