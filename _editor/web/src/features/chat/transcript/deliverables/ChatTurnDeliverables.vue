<script setup lang="ts">
import type { IconName } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import ResultPreview from "../../../../parts/workspace/ResultPreview.vue";
import { saveResult } from "../../../../models/workspace/viewers/resultFiles";
import { setHtmlPreviewed } from "../../../../models/workspace/viewers/htmlPreviewed";
import { useChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import { askShareLink } from "../../../../models/share-links/shareLinkAsk";
import { type ChatDeliverable, deliverableName, headliners } from "./deliverables";

// The documents a finished turn made or changed, under its answer where it is read: one chip each, the file's name over
// what kind of document it is, a press opening it in the editor's viewer for that kind. A web page opens rendered, since
// a person opening it from here wants the page rather than its source (htmlPreviewed.ts). Where the chat can reach the
// conversation's recorded results, each chip also downloads its document and prints it, and a reader with no Files to
// open it in (a guest) gets the document over the chat instead (ResultPreview). A file that only lies in the artifacts
// folder (ChatDeliverable.left) opens in the editor's viewer, which has the rest, so a guest is not shown it.

const t = useT();

// `label` names the row where it is not one turn's (a conversation's whole results, PlainResultReview). `live` is a turn
// still writing them: each chip says so, and one opened then follows the agent's writes as they land.
const props = defineProps<{ deliverables: readonly ChatDeliverable[]; label?: string; live?: boolean }>();

// Absent where nothing can be opened (a card mounted outside a chat); the chips still say what the turn made.
const surface = useChatSurface();
const openFile = surface.openFile;
const conversationId = computed(() => surface.resultConversation?.());
const resultBox = computed(() => surface.resultBox?.());
// The document over the chat: which one, whether it is showing, and whether it prints as soon as it is drawn.
const previewPath = ref(``);
const previewOpen = ref(false);
const printOnOpen = ref(false);
const actionError = ref<string>();

const download = async (path: string): Promise<void> => {
    if (conversationId.value === undefined) {
        return;
    }
    actionError.value = undefined;
    try {
        await saveResult(conversationId.value, path, resultBox.value);
    } catch {
        actionError.value = t(`workspace.results.downloadFailed`);
    }
};

const preview = (path: string, printing = false): void => {
    previewPath.value = path;
    printOnOpen.value = printing;
    previewOpen.value = true;
};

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

// Over the chat for a reader with no Files, or where nothing else can open it; in the viewer for everyone else.
const inPlace = computed(() => conversationId.value !== undefined && (surface.resultsInPlace?.() === true || openFile === undefined));

// What a chat at its usual width takes in at a glance; a turn that left more says how many, and a press shows them.
const SHOWN = 6;
const all = ref(false);
const offered = computed(() => props.deliverables.filter((deliverable) => deliverable.left !== true || !inPlace.value));
const listed = computed(() => (all.value ? offered.value : headliners(offered.value, SHOWN)));
const more = computed(() => offered.value.length - listed.value.length);

const chips = computed(() =>
    listed.value.map((deliverable) => {
        const look = LOOK[deliverable.kind];
        const served = deliverable.left !== true;
        return { deliverable, name: deliverableName(deliverable.path), kind: look.kind(), icon: look.icon, tint: look.tint, served };
    }),
);
const openable = computed(() => inPlace.value || openFile !== undefined);
// A link that opens while the sandbox is off, for whoever the document was made for: offered to a reader with Files, since
// a guest reading the results over the chat has no workspace to share from.
const shareable = computed(() => openFile !== undefined && surface.resultsInPlace?.() !== true);
// The panel hangs off the chip's own Share, so the link is made beside the document it is for.
const share = (deliverable: ChatDeliverable, event: MouseEvent): void => {
    const pressed = event.currentTarget;
    void askShareLink({ source: { kind: `file`, path: deliverable.path } }, pressed instanceof HTMLElement ? pressed : undefined);
};

const open = (deliverable: ChatDeliverable): void => {
    if (inPlace.value) {
        preview(deliverable.path);
        return;
    }
    if (deliverable.kind === `html`) {
        setHtmlPreviewed(deliverable.path, true);
    }
    openFile?.(deliverable.path);
};

const ACTION = `flex shrink-0 items-center gap-1 px-2 text-2xs text-muted transition-colors hover:bg-overlay hover:text-content`;
</script>

<template>
    <!-- Inset like the answer's own prose, as the turn's pictures are (ChatTurnShots). -->
    <section v-if="chips.length > 0" class="flex flex-wrap gap-1.5 px-3.5" :aria-label="label ?? t(`chat.chatTurnDeliverables.region`)">
        <div
            v-for="chip in chips"
            :key="chip.deliverable.path"
            class="chat-inset flex min-w-0 max-w-full items-stretch overflow-hidden border border-line transition-colors hover:border-line-strong"
        >
            <button
                type="button"
                class="flex min-w-0 max-w-64 items-center gap-2 py-1.5 pr-3 pl-2 text-left enabled:cursor-pointer"
                :disabled="!openable"
                :aria-label="t(`chat.chatTurnDeliverables.open`, { name: chip.name, kind: chip.kind })"
                v-tooltip.top="chip.deliverable.path"
                @click="open(chip.deliverable)"
            >
                <Icon :name="chip.icon" class="shrink-0 text-sm" :class="chip.tint" />
                <span class="flex min-w-0 flex-col">
                    <span class="truncate text-xs font-medium text-content">{{ chip.name }}</span>
                    <span class="flex min-w-0 items-center gap-1 truncate text-2xs text-subtle">
                        <!-- On one line: a break between the dot and the words would open the words with a space. -->
                        <span v-if="live" class="size-1.5 shrink-0 animate-pulse rounded-full bg-success" aria-hidden="true"></span>{{ live ? t(`chat.chatTurnDeliverables.beingWritten`, { kind: chip.kind }) : chip.kind }}
                    </span>
                </span>
            </button>
            <!-- What a person does with a result besides reading it, beside it in words, not behind a menu. -->
            <button
                v-if="shareable && chip.served"
                type="button"
                :class="[ACTION, `border-l border-line`]"
                :aria-label="t(`workspace.results.shareNamed`, { name: chip.name })"
                @click="share(chip.deliverable, $event)"
            >
                <Icon name="send" />
                <span>{{ t(`workspace.results.share`) }}</span>
            </button>
            <template v-if="conversationId !== undefined && chip.served">
                <button
                    type="button"
                    :class="[ACTION, shareable ? `` : `border-l border-line`]"
                    :aria-label="t(`workspace.results.downloadNamed`, { name: chip.name })"
                    @click="download(chip.deliverable.path)"
                >
                    <Icon name="download" />
                    <span>{{ t(`workspace.results.download`) }}</span>
                </button>
                <button
                    type="button"
                    :class="ACTION"
                    :aria-label="t(`workspace.results.printNamed`, { name: chip.name })"
                    @click="preview(chip.deliverable.path, true)"
                >
                    <Icon name="print" />
                    <span>{{ t(`workspace.results.print`) }}</span>
                </button>
            </template>
        </div>
        <button
            v-if="more > 0"
            type="button"
            class="touch-target cursor-pointer self-center px-1.5 text-xs text-muted transition-colors hover:text-content"
            @click="all = true"
        >
            {{ t(`chat.chatTurnDeliverables.more`, { count: more }) }}
        </button>
        <p v-if="actionError" role="alert" class="w-full text-xs text-danger">{{ actionError }}</p>
        <!-- Inside the one root, so a caller's class reaches the row; the dialog itself is drawn over the page. -->
        <ResultPreview
            v-if="conversationId !== undefined && previewPath !== ``"
            v-model:open="previewOpen"
            :conversation-id="conversationId"
            :path="previewPath"
            :at="resultBox"
            :print-on-open="printOnOpen"
        />
    </section>
</template>
