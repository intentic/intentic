<script setup lang="ts">
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import type { ShareManifestFile } from "@intentic/sandbox-contract/schemas/share-link";
import { computed, defineAsyncComponent, onBeforeUnmount, ref, watch } from "vue";
import { useOpening } from "../opening";
import { fileName, type RendererKind, rendererFor } from "../renderers";
import { markdownPictures } from "../renderers/markdownRefs";
import DownloadCard from "../renderers/DownloadCard.vue";
import HtmlFrame from "../renderers/HtmlFrame.vue";
import ImagePane from "../renderers/ImagePane.vue";
import MediaView from "../renderers/MediaView.vue";
import type { ShareSession } from "../session";
import PrimaryButton from "./PrimaryButton.vue";
import StatusScreen from "./StatusScreen.vue";

// One file of a share, opened and drawn by its kind. A page of a folder that holds a site is drawn with the rest of
// the folder beside it in the frame, so its stylesheets, scripts and pictures load as they would on a server.

// Larger renderers come in only when a file of their kind opens: pdf.js is 2 MB, the highlighter and the Markdown
// engine are not small either.
const PdfView = defineAsyncComponent(() => import(`../renderers/PdfView.vue`));
const MarkdownView = defineAsyncComponent(() => import(`../renderers/MarkdownView.vue`));
const TextView = defineAsyncComponent(() => import(`../renderers/TextView.vue`));

const { session, file, set } = defineProps<{
    session: ShareSession;
    file: ShareManifestFile;
    // Every file of the share: what a site's page and a Markdown file may reach.
    set: readonly ShareManifestFile[];
}>();
const emit = defineEmits<{ download: []; navigate: [path: string] }>();
const t = useT();

// What a site sends its frame: the rest of the folder, except files too large to be worth decrypting for a page.
const SITE_FILE_MAX_BYTES = 25 * 2 ** 20;
// The seal shows only once opening takes longer than this, so a small file does not flash it.
const PROGRESS_DELAY_MS = 200;

const kind = computed((): RendererKind => rendererFor(file));
const byPath = computed(() => new Map(set.map((entry) => [entry.path, entry])));

// The files this view needs open before it draws. A file with no view is opened only when it is downloaded.
const needed = async (): Promise<readonly ShareManifestFile[]> => {
    if (kind.value === `download`) {
        return [];
    }
    if (kind.value === `html`) {
        return [file, ...set.filter((entry) => entry.path !== file.path && entry.size <= SITE_FILE_MAX_BYTES)];
    }
    if (kind.value === `markdown` && set.length > 1) {
        const source = new TextDecoder().decode(await session.file(file));
        const pictures = markdownPictures(source, file.path, (path) => rendererFor(byPath.value.get(path) ?? { path, type: ``, size: 0 }) === `image`);
        return [file, ...pictures.map((path) => byPath.value.get(path)).filter((entry): entry is ShareManifestFile => entry !== undefined)];
    }
    return [file];
};

const { state, open } = useOpening(session);
const slow = ref(false);
let slowTimer: ReturnType<typeof setTimeout> | undefined;
const start = async (): Promise<void> => {
    slow.value = false;
    clearTimeout(slowTimer);
    slowTimer = setTimeout(() => {
        slow.value = true;
    }, PROGRESS_DELAY_MS);
    await open(await needed());
    clearTimeout(slowTimer);
};
watch(() => file.path, () => void start(), { immediate: true });
onBeforeUnmount(() => clearTimeout(slowTimer));

const progress = computed(() => (state.value.phase === `opening` && state.value.total > 0 ? Math.round((state.value.done / state.value.total) * 100) : 0));
const progressLine = computed(() =>
    state.value.phase === `opening` && state.value.total > 2 ** 20 ? t(`viewer.file.progress`, { done: formatBytes(state.value.done), total: formatBytes(state.value.total) }) : ``,
);

const bytesOf = (path: string): Uint8Array => (state.value.phase === `ready` ? state.value.bytes.get(path) : undefined) ?? new Uint8Array();
const frameFiles = computed(() =>
    state.value.phase === `ready` ? [...state.value.bytes].map(([path, bytes]) => ({ path, type: byPath.value.get(path)?.type ?? ``, bytes })) : [],
);
const pictures = computed(
    () => new Map(frameFiles.value.filter((entry) => entry.path !== file.path).map((entry) => [entry.path, { bytes: entry.bytes, type: entry.type }])),
);
const inSet = (path: string): boolean => byPath.value.has(path);
</script>

<template>
    <template v-if="state.phase === `opening`">
        <StatusScreen v-if="slow" :title="t(`viewer.file.opening`, { name: fileName(file.path) })" :line="progressLine" :progress="progress" />
    </template>
    <StatusScreen v-else-if="state.phase === `failed`" :title="t(`viewer.file.couldNotOpen`)" :line="t(`viewer.file.couldNotOpenLine`)" muted>
        <PrimaryButton @click="start">{{ t(`viewer.closed.retry`) }}</PrimaryButton>
    </StatusScreen>
    <PdfView v-else-if="kind === `pdf`" :key="file.path" :bytes="bytesOf(file.path)" />
    <ImagePane v-else-if="kind === `image`" :key="file.path" :bytes="bytesOf(file.path)" :type="file.type" />
    <MediaView
        v-else-if="kind === `video` || kind === `audio`"
        :key="file.path"
        :bytes="bytesOf(file.path)"
        :type="file.type"
        :name="fileName(file.path)"
        :kind="kind"
    />
    <MarkdownView
        v-else-if="kind === `markdown`"
        :key="file.path"
        :bytes="bytesOf(file.path)"
        :path="file.path"
        :pictures="pictures"
        :in-set="inSet"
        @navigate="emit(`navigate`, $event)"
    />
    <HtmlFrame v-else-if="kind === `html`" :key="file.path" :entry="file.path" :files="frameFiles" />
    <TextView v-else-if="kind === `text`" :key="file.path" :bytes="bytesOf(file.path)" :path="file.path" />
    <DownloadCard v-else :name="fileName(file.path)" :type="file.type" :size="file.size" @download="emit(`download`)" />
</template>
