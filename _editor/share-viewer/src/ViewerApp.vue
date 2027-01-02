<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import type { ShareManifestFile } from "@intentic/sandbox-contract/schemas/share-link";
import { computed, defineAsyncComponent, onMounted, ref, useTemplateRef, watch } from "vue";
import FileView from "./components/FileView.vue";
import FolderView from "./components/FolderView.vue";
import PasswordWall from "./components/PasswordWall.vue";
import PrimaryButton from "./components/PrimaryButton.vue";
import ReportDialog from "./components/ReportDialog.vue";
import SignInWall from "./components/SignInWall.vue";
import StatusScreen from "./components/StatusScreen.vue";
import TopBar from "./components/TopBar.vue";
import { saveBytes } from "./download";
import { readLink } from "./link";
import { fileName } from "./renderers";
import { followSection } from "./sections";
import { createShareSession } from "./session";

// The page a shared link opens: read the link, ask the share host what stands before the copy, pass the wall, open
// the manifest, then draw the share as what it is (one file, a folder, a conversation).

// The conversation view brings the editor's chat components with it; only a conversation pays.
const ConversationView = defineAsyncComponent(() => import(`./components/ConversationView.vue`));

const t = useT();
const link = readLink(window.location);
const session = link.ok ? createShareSession(link) : undefined;
const state = computed(() => session?.state.value);

onMounted(() => void session?.start());

const manifest = computed(() => (state.value?.kind === `open` ? state.value.manifest : undefined));
const sender = computed(() => {
    const now = state.value;
    return now !== undefined && `sender` in now ? now.sender : undefined;
});

// The file Download saves: the one on screen.
const current = ref<ShareManifestFile>();
watch(manifest, (opened) => {
    current.value = opened?.kind === `file` ? opened.files.find((file) => file.path === opened.entry) : undefined;
    document.title = opened === undefined ? `Intentic` : opened.title;
});

const drawer = ref(false);
// Where a conversation puts its own buttons: what they do came with it, in its own download.
const barSeat = useTemplateRef<HTMLElement>(`barSeat`);
const reporting = ref(false);
const downloadProgress = ref<number>();

const download = async (): Promise<void> => {
    const file = current.value;
    if (session === undefined || file === undefined || downloadProgress.value !== undefined) {
        return;
    }
    downloadProgress.value = 0;
    try {
        const bytes = await session.file(file, (done, total) => {
            downloadProgress.value = total === 0 ? 100 : Math.round((done / total) * 100);
        });
        saveBytes(fileName(file.path), file.type, bytes);
    } finally {
        downloadProgress.value = undefined;
    }
};

// What a link that does not open says: a title and, where there is one, what to do about it.
const closedWords = computed((): { readonly title: string; readonly line: string } | undefined => {
    if (!link.ok) {
        return link.reason === `incomplete`
            ? { title: t(`viewer.closed.incomplete`), line: t(`viewer.closed.incompleteLine`) }
            : { title: t(`viewer.closed.notALink`), line: t(`viewer.closed.notALinkLine`) };
    }
    const now = state.value;
    if (now?.kind === `damaged`) {
        return { title: t(`viewer.closed.damaged`), line: t(`viewer.closed.damagedLine`) };
    }
    if (now?.kind !== `closed`) {
        return undefined;
    }
    switch (now.why) {
        case `expired`:
            return { title: t(`viewer.closed.expired`), line: t(`viewer.closed.expiredLine`) };
        case `removed`:
            return { title: t(`viewer.closed.removed`), line: t(`viewer.closed.removedLine`) };
        case `held`:
            return { title: t(`viewer.closed.held`), line: `` };
        default:
            return { title: t(`viewer.closed.unknown`), line: t(`viewer.closed.unknownLine`) };
    }
});

const isConversation = computed(() => manifest.value?.kind === `conversation`);
const canReport = computed(
    () => session?.reports === true && (state.value?.kind === `open` || state.value?.kind === `password` || state.value?.kind === `sign-in`),
);

// The page is one moment rather than a share: a wall, or a link that does not open. It stands on the look's picture.
const moment = computed(() => {
    const kind = state.value?.kind;
    return closedWords.value !== undefined || kind === `unreachable` || kind === `password` || kind === `sign-in`;
});
</script>

<template>
    <div class="@container relative isolate flex h-dvh flex-col overflow-hidden">
        <div v-if="moment" class="viewer-dusk absolute inset-0 -z-10" aria-hidden="true" />
        <TopBar
            :class="isConversation && `@min-[66rem]:hidden`"
            :sender="sender"
            :title="manifest?.title"
            :can-download="current !== undefined"
            :can-report="canReport"
            :show-files="manifest?.kind === `folder`"
            :download-progress="downloadProgress"
            @download="download"
            @report="reporting = true"
            @files="drawer = true"
        >
            <template #actions><div ref="barSeat" class="contents" /></template>
        </TopBar>
        <main class="relative min-h-0 flex-1 overflow-y-auto" @click="followSection">
            <StatusScreen v-if="closedWords" :title="closedWords.title" :line="closedWords.line" muted />
            <StatusScreen v-else-if="state?.kind === `unreachable`" :title="t(`viewer.closed.unreachable`)" :line="t(`viewer.closed.unreachableLine`)" muted>
                <PrimaryButton @click="session?.start()">{{ t(`viewer.closed.retry`) }}</PrimaryButton>
            </StatusScreen>
            <PasswordWall v-else-if="session && state?.kind === `password`" :session="session" :sender="state.sender" />
            <SignInWall
                v-else-if="session && state?.kind === `sign-in`"
                :session="session"
                :sender="state.sender"
                :google-client-id="state.googleClientId"
                :again="state.again"
            />
            <template v-else-if="session && manifest">
                <FolderView v-if="manifest.kind === `folder`" v-model:drawer="drawer" :session="session" :manifest="manifest" @current="current = $event" @download="download" />
                <ConversationView
                    v-else-if="manifest.kind === `conversation`"
                    :session="session"
                    :manifest="manifest"
                    :bar="barSeat ?? undefined"
                    :place="link.ok ? link.place : undefined"
                    :sender="sender"
                    :can-report="canReport"
                    @report="reporting = true"
                />
                <FileView v-else-if="current" :session="session" :file="current" :set="manifest.files" @download="download" />
            </template>
            <!-- Loading the status, or opening the manifest: the seal alone, at rest, for the moment that takes. -->
            <StatusScreen v-else />
        </main>
        <ReportDialog v-if="session" v-model:open="reporting" :session="session" />
    </div>
</template>
