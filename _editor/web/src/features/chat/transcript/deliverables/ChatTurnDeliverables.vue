<script setup lang="ts">
import type { ActionItem } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { basename } from "@intentic/ui/path";
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { agentScope } from "../../../../app/workspaceScope";
import ResultPreview from "../../../../parts/workspace/ResultPreview.vue";
import { stopWaiting, whenNear } from "../../../../models/workspace/home/nearViewport";
import { forgetPageTile } from "../../../../models/workspace/viewers/pageTiles";
import { saveResult } from "../../../../models/workspace/viewers/resultFiles";
import { setHtmlPreviewed } from "../../../../models/workspace/viewers/htmlPreviewed";
import { useChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import { workspaceSend } from "../../../../models/send-to/workspaceFiles";
import { type ChatDeliverable, headliners, isAside } from "./deliverables";
import DeliverableRow from "./DeliverableRow.vue";
import ChatPagePlate from "./page/ChatPagePlate.vue";
import { pageNameOf, placeOf } from "./page/pageName";

// What a turn hands over, under its answer where it is read: a web page as a picture of itself (ChatPagePlate), any other
// document as a line saying what it is (DeliverableRow), and the project's own HTML the turn touched along the way as a
// count, since nobody asked to be handed an app's `index.html`. A press opens a file in the editor's viewer for its kind,
// a web page rendered, since a person opening it from here wants the page rather than its source (htmlPreviewed.ts).
// Where the chat can reach the conversation's recorded results, each can also be downloaded and printed, and a reader
// with no Files to open it in (a guest) gets it over the chat instead (ResultPreview). A file that only lies in the
// artifacts folder (ChatDeliverable.left) opens in the editor's viewer, which has the rest, so a guest is not shown it.

const t = useT();

const props = defineProps<{
    deliverables: readonly ChatDeliverable[];
    /** The files being written this moment by a turn still at work; undefined for one that has finished. */
    writing?: ReadonlySet<string> | undefined;
    /** Whose checkout the pages are read in, undefined for the shared tree. */
    agent?: string | undefined;
}>();

// Absent where nothing can be opened (a card mounted outside a chat); the list still says what the turn made.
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

// Over the chat for a reader with no Files, or where nothing else can open it; in the viewer for everyone else.
const inPlace = computed(() => conversationId.value !== undefined && (surface.resultsInPlace?.() === true || openFile === undefined));
const openable = computed(() => inPlace.value || openFile !== undefined);
// A reader with Files is the one who can share from them, and the one the sandbox draws a page's picture for: a guest
// reading results over the chat has no workspace to read either from.
const withFiles = computed(() => openFile !== undefined && surface.resultsInPlace?.() !== true);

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

// Whether the agent is writing it this moment, for it to say so and hand nothing out half written.
const isWriting = (path: string): boolean => props.writing?.has(path) === true;

const actionsFor = ({ path, left }: ChatDeliverable): readonly ActionItem[] => {
    if (left === true || isWriting(path)) {
        return [];
    }
    const actions: ActionItem[] = [];
    if (withFiles.value) {
        // To another sandbox or a contact, or as a link that opens while the sandbox is off; its panel hangs off the ⋯.
        const send = workspaceSend([{ path, type: `file` }], scope.value, true);
        if (send !== undefined) {
            actions.push({ id: `send`, label: send.label, icon: `send`, run: send.run });
        }
    }
    if (conversationId.value !== undefined) {
        actions.push(
            { id: `download`, label: t(`workspace.results.download`), icon: `download`, run: () => void download(path) },
            { id: `print`, label: t(`workspace.results.print`), icon: `print`, run: () => preview(path, true) },
        );
    }
    return actions;
};

// What a chat at its usual width takes in at a glance; a turn that left more says how many, and a press shows them.
const SHOWN = 6;
const all = ref(false);
const offered = computed(() => props.deliverables.filter((deliverable) => deliverable.left !== true || !inPlace.value));
const aside = computed(() => offered.value.filter((deliverable) => isAside(deliverable, props.writing !== undefined)));
const handed = computed(() => offered.value.filter((deliverable) => !aside.value.includes(deliverable)));
const listed = computed(() => (all.value ? handed.value : headliners(handed.value, SHOWN)));
const more = computed(() => handed.value.length - listed.value.length);
const plates = computed(() => (withFiles.value ? listed.value.filter(({ kind }) => kind === `html`) : []));
const rows = computed(() => listed.value.filter((deliverable) => !plates.value.includes(deliverable)));
const asideShown = ref(false);

const nameOf = ({ kind, path }: ChatDeliverable): string => (kind === `html` ? pageNameOf(path, undefined).name : basename(path));
const folderOf = (path: string): string => placeOf(path).split(`/`).slice(0, -1).join(`/`);

// --- The pages' pictures -------------------------------------------------------------------------------------------
const scope = computed(() => agentScope(props.agent));
// A turn far up the transcript asks for nothing until it is scrolled near, so the one the chat opens on loads first.
const root = useTemplateRef<HTMLElement>(`root`);
const near = ref(false);
onMounted(() => {
    if (root.value !== null) {
        whenNear(root.value, () => (near.value = true));
    }
});
onBeforeUnmount(() => {
    if (root.value !== null) {
        stopWaiting(root.value);
    }
});
// A page is drawn again once the agent has finished writing it, and once more when the turn ends, which may have written
// a stylesheet beside it after.
watch(
    () => props.writing,
    (now, before) => {
        for (const { path } of plates.value) {
            if (now === undefined || (before?.has(path) === true && !now.has(path))) {
                forgetPageTile(scope.value, path);
            }
        }
    },
);

// The one block a turn's documents stand in, as wide as a page standing alone.
const LINES = `chat-inset flex w-full max-w-110 flex-col divide-y divide-line-subtle overflow-hidden border border-line`;
const QUIET_PRESS = `touch-target cursor-pointer text-subtle underline-offset-2 transition-colors hover:text-content hover:underline`;
</script>

<template>
    <!-- Inset like the answer's own prose, as the turn's pictures are (ChatTurnShots). -->
    <section v-if="offered.length > 0" ref="root" class="flex flex-col gap-3 px-3.5" :aria-label="t(`chat.chatTurnDeliverables.region`)">
        <!-- Two or more keep the columns of three, so a page is the same size whether its turn made two or six. -->
        <ul v-if="plates.length > 0" class="grid gap-x-2.5 gap-y-3.5" :class="plates.length === 1 ? `max-w-110` : `grid-cols-3`">
            <ChatPagePlate
                v-for="page in plates"
                :key="page.path"
                :path="page.path"
                :scope="scope"
                :near="near"
                :large="plates.length === 1"
                :writing="isWriting(page.path)"
                :openable="openable"
                :actions="actionsFor(page)"
                @open="open(page)"
            />
        </ul>
        <ul v-if="rows.length > 0" :class="LINES">
            <DeliverableRow
                v-for="row in rows"
                :key="row.path"
                :kind="row.kind"
                :name="nameOf(row)"
                :path="row.path"
                :writing="isWriting(row.path)"
                :openable="openable"
                :actions="actionsFor(row)"
                @open="open(row)"
            />
        </ul>
        <button v-if="more > 0" type="button" class="self-start text-xs" :class="QUIET_PRESS" @click="all = true">
            {{ t(`chat.chatTurnDeliverables.more`, { count: more }) }}
        </button>
        <!-- The project's own pages, said once and quietly; the press is the word, not the line. -->
        <p v-if="aside.length > 0" class="flex items-center gap-1.5 text-2xs text-subtle">
            <Icon name="code" class="text-2xs" />
            <span>{{ t(`chat.chatTurnDeliverables.aside`, { count: aside.length }, aside.length) }}</span>
            <span aria-hidden="true">·</span>
            <button type="button" :class="QUIET_PRESS" :aria-expanded="asideShown" @click="asideShown = !asideShown">
                {{ asideShown ? t(`chat.chatTurnShots.hide`) : t(`chat.chatTurnShots.show`) }}
            </button>
        </p>
        <ul v-if="asideShown && aside.length > 0" :class="LINES">
            <DeliverableRow
                v-for="file in aside"
                :key="file.path"
                :kind="file.kind"
                :name="basename(file.path)"
                :path="file.path"
                :detail="folderOf(file.path)"
                :writing="isWriting(file.path)"
                :openable="openable"
                :actions="actionsFor(file)"
                @open="open(file)"
            />
        </ul>
        <p v-if="actionError" role="alert" class="text-xs text-danger">{{ actionError }}</p>
        <!-- Inside the one root, so a caller's class reaches the list; the dialog itself is drawn over the page. -->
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
