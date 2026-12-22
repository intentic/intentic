<script setup lang="ts">
import { AnchoredOverlay, explorerColorClass, iconForEntry, useHoverIntent, useLatest } from "@intentic/ui";
import { extensionOf, formatOf } from "@intentic/ui/file-format";
import { formatBytes } from "@intentic/ui/format";
import { computed, shallowRef, useTemplateRef, watch } from "vue";
import { useMessageBytes } from "../../../../models/messages/rich/messageBytes";
import { type FileLook, type MessageFile, readsAsText } from "../../../../models/messages/rich/messageFiles";
import { renderViewerForExtension, useViewerComponent } from "../../../../workbench/views/viewerRegistry";
import FileLead from "./FileLead.vue";
import { useFileWords } from "./useFileWords";

// A LOOK AT A FILE WITHOUT OPENING IT: its first lines, or a document's first page, in a card beside the file while the
// pointer rests on it or a key brought the focus there. Nothing is read until then. A phone has no pointer to rest, and
// opens the file on a tap.

// The wrapped press is what the caller places; the card floats over the page.
defineOptions({ inheritAttrs: false });
const props = defineProps<{ message: string; file: MessageFile; look: FileLook; disabled: boolean }>();

const LINES = 16;
// A document is parsed whole under the pointer, so a large one is left to the press that opens it.
const DOCUMENT_BYTES = 4 * 1024 * 1024;

const root = useTemplateRef<HTMLElement>(`root`);
const hover = useHoverIntent({ open: 350, close: 120, warm: 500 });
const viewer = computed(() =>
    props.look === `document` && formatOf(props.file.name).pages === true && props.file.size <= DOCUMENT_BYTES
        ? renderViewerForExtension(extensionOf(props.file.name))
        : undefined,
);
const shows = computed(() => !props.disabled && props.file.size > 0 && (readsAsText(props.look) || viewer.value?.fetch === `blob`));
const open = computed({
    get: () => hover.shown.value && shows.value,
    set: (value: boolean) => {
        if (!value) {
            hover.hide();
        }
    },
});
const onEnter = (event: PointerEvent): void => {
    if (shows.value && event.pointerType !== `touch`) {
        hover.enter();
    }
};
const onFocus = (event: FocusEvent): void => {
    if (shows.value && event.target instanceof Element && event.target.matches(`:focus-visible`)) {
        hover.show();
    }
};

const words = useFileWords(
    () => props.message,
    () => props.file,
    () => open.value && readsAsText(props.look),
);

const bytes = useMessageBytes();
const component = useViewerComponent(viewer);
const document = shallowRef<Blob>();
const latest = useLatest();
watch(
    () => open.value && viewer.value !== undefined,
    async (wanted) => {
        const isLatest = latest();
        if (!wanted) {
            return;
        }
        // allow(silent-catch): a document that cannot be read has no look; the press that opens it says why.
        const blob = await bytes.read(props.message, props.file.name).catch(() => undefined);
        if (isLatest()) {
            document.value = blob;
        }
    },
);
</script>

<template>
    <span ref="root" v-bind="$attrs" @pointerenter="onEnter" @pointerleave="hover.leave()" @focusin="onFocus" @focusout="hover.hide()" @click.capture="hover.hide()">
        <slot />
    </span>
    <AnchoredOverlay v-model="open" :anchor="root ?? undefined" side="top" cross="start" :gap="6" :restore-focus="false">
        <div class="pointer-events-none flex min-h-0 w-[min(32rem,calc(100vw-2rem))] flex-col text-left" data-file-quick-look>
            <div class="flex shrink-0 items-baseline gap-2 border-b border-line-subtle px-3 py-2 text-2xs">
                <Icon :name="iconForEntry(file.name, `file`)" class="shrink-0" :class="explorerColorClass(file.name, `file`, false)" />
                <span class="min-w-0 flex-1 truncate font-medium text-content">{{ file.name }}</span>
                <span class="shrink-0 text-subtle tabular-nums">{{ formatBytes(file.size) }}</span>
            </div>
            <div v-if="viewer" class="h-80 overflow-hidden bg-canvas">
                <div v-if="component && document" class="h-full w-full [zoom:0.7] [&_*]:[scrollbar-width:none]">
                    <component :is="component" :blob="document" :path="file.name" />
                </div>
            </div>
            <div v-else-if="words.state === `read`" class="max-h-80 overflow-hidden px-3 py-2.5">
                <FileLead :name="file.name" :look="look" :text="words.text" :lines="LINES" />
            </div>
            <div v-else class="h-32" aria-hidden="true" />
        </div>
    </AnchoredOverlay>
</template>
