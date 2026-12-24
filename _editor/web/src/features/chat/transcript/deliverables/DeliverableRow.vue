<script setup lang="ts">
import { type ActionItem, Icon, type IconName } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { ChatDeliverable } from "./deliverables";
import DeliverableMenu from "./DeliverableMenu.vue";
import WritingMark from "./WritingMark.vue";

// One of a turn's files as a line: a Word file, a deck, a sheet, which no picture tells apart better than its name does,
// and a page where there is no picture of it to show. The line opens it; what else can be done with it is behind its ⋯.

const { kind, name, path, detail, writing = false, openable, actions } = defineProps<{
    kind: ChatDeliverable["kind"];
    name: string;
    path: string;
    /** At the line's end in place of the kind, where the kind is what every line beside it shares. */
    detail?: string | undefined;
    /** The agent is writing it this moment. */
    writing?: boolean;
    openable: boolean;
    actions: readonly ActionItem[];
}>();
const emit = defineEmits<{ open: [] }>();
const t = useT();

// The glyph, its tint (the file tree's own category hues) and the words per kind.
const LOOK = {
    docx: { icon: `file-edit`, tint: `text-file-code`, kind: () => t(`chat.chatTurnDeliverables.word`) },
    odt: { icon: `file-edit`, tint: `text-file-code`, kind: () => t(`chat.chatTurnDeliverables.odt`) },
    rtf: { icon: `file-edit`, tint: `text-file-code`, kind: () => t(`chat.chatTurnDeliverables.rtf`) },
    pptx: { icon: `picture-in-picture`, tint: `text-file-style`, kind: () => t(`chat.chatTurnDeliverables.slides`) },
    odp: { icon: `picture-in-picture`, tint: `text-file-style`, kind: () => t(`chat.chatTurnDeliverables.odp`) },
    xlsx: { icon: `th-large`, tint: `text-file-data`, kind: () => t(`chat.chatTurnDeliverables.sheet`) },
    ods: { icon: `th-large`, tint: `text-file-data`, kind: () => t(`chat.chatTurnDeliverables.ods`) },
    pdf: { icon: `file-pdf`, tint: `text-danger`, kind: () => t(`chat.chatTurnDeliverables.pdf`) },
    html: { icon: `globe`, tint: `text-file-doc`, kind: () => t(`chat.chatTurnDeliverables.page`) },
    markdown: { icon: `file-edit`, tint: `text-file-doc`, kind: () => t(`chat.chatTurnDeliverables.markdown`) },
    table: { icon: `th-large`, tint: `text-file-data`, kind: () => t(`chat.chatTurnDeliverables.table`) },
    video: { icon: `play`, tint: `text-file-image`, kind: () => t(`chat.chatTurnDeliverables.video`) },
    audio: { icon: `waveform`, tint: `text-file-audio`, kind: () => t(`chat.chatTurnDeliverables.audio`) },
    archive: { icon: `box`, tint: `text-file-archive`, kind: () => t(`chat.chatTurnDeliverables.archive`) },
    program: { icon: `desktop`, tint: `text-muted`, kind: () => t(`chat.chatTurnDeliverables.program`) },
} satisfies Record<ChatDeliverable["kind"], { readonly icon: IconName; readonly tint: string; readonly kind: () => string }>;
const look = computed(() => LOOK[kind]);
</script>

<template>
    <li class="flex min-w-0 items-center pr-1 transition-colors" :class="openable && `hover:bg-overlay`">
        <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-2 py-2 pr-2 pl-2.5 text-left enabled:cursor-pointer"
            :disabled="!openable"
            :aria-label="t(`chat.chatTurnDeliverables.open`, { name, kind: look.kind() })"
            v-tooltip.top="path"
            @click="emit(`open`)"
        >
            <Icon :name="look.icon" class="shrink-0 text-sm" :class="look.tint" />
            <span class="min-w-0 flex-1 truncate text-xs font-medium text-content">{{ name }}</span>
            <WritingMark v-if="writing" class="shrink-0" />
            <span v-else class="max-w-1/2 shrink-0 truncate text-2xs text-subtle">{{ detail ?? look.kind() }}</span>
        </button>
        <DeliverableMenu v-if="actions.length > 0" :actions="actions" :name="name" />
    </li>
</template>
