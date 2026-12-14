<script setup lang="ts">
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { SharePayloadSchema } from "@intentic/sandbox-contract/events/transcript";
import { SHARE_CONVERSATION_ENTRY, type ShareManifest } from "@intentic/sandbox-contract/schemas/share-link";
import type { MountedConversation } from "@intentic/share-view/mount";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useBlobUrls } from "../blobUrl";
import { isHtmlPath } from "../frame/rewrite";
import { useOpening } from "../opening";
import type { ShareSession } from "../session";
import PrimaryButton from "./PrimaryButton.vue";
import StatusScreen from "./StatusScreen.vue";

// A shared conversation, drawn by share-view's own components so it looks as it does published: its payload
// (conversation.json) and its pictures and pages (files/...) are decrypted here, then share-view is mounted with a host
// that names each picture's blob: URL and frames each page in the opaque frame, as a shared HTML page is.

const { session, manifest } = defineProps<{ session: ShareSession; manifest: ShareManifest }>();
const t = useT();

const element = ref<HTMLDivElement>();
const broken = ref(false);
const { state, open } = useOpening(session);
const blobUrl = useBlobUrls();
let mounted: MountedConversation | undefined;
let gone = false;

const FRAME_SRC = `/frame.html`;

const show = async (): Promise<void> => {
    broken.value = false;
    await open(manifest.files);
    if (state.value.phase !== `ready` || element.value === undefined || gone) {
        return;
    }
    const files = state.value.bytes;
    const entry = files.get(SHARE_CONVERSATION_ENTRY);
    let json: unknown;
    try {
        json = JSON.parse(new TextDecoder().decode(entry ?? new Uint8Array()));
    } catch {
        // allow(silent-catch): the payload's own schema below reports it as unreadable.
        json = undefined;
    }
    const payload = SharePayloadSchema.safeParse(json);
    if (!payload.success) {
        broken.value = true;
        return;
    }
    const types = new Map(manifest.files.map((file) => [file.path, file.type]));
    const pictures = new Map<string, string>();
    for (const [path, bytes] of files) {
        if (path !== SHARE_CONVERSATION_ENTRY && !isHtmlPath(path, types.get(path))) {
            pictures.set(path, blobUrl(bytes, types.get(path) ?? ``));
        }
    }
    const { mountShareConversation } = await import(`@intentic/share-view/mount`);
    if (gone) {
        return;
    }
    mounted = await mountShareConversation(element.value, payload.data, {
        picture: (path) => pictures.get(path),
        page: {
            src: (path) => (files.has(path) ? FRAME_SRC : undefined),
            loaded: (frame, path) => {
                const bytes = files.get(path);
                if (bytes !== undefined) {
                    // `*`: the frame's origin is opaque; it takes only its parent's first message.
                    frame.contentWindow?.postMessage({ entry: path, files: [{ path, type: `text/html`, bytes }] }, `*`);
                }
            },
        },
        footer: false,
    });
};

onMounted(() => void show());
onBeforeUnmount(() => {
    gone = true;
    mounted?.unmount();
});

const progress = computed(() => (state.value.phase === `opening` && state.value.total > 0 ? Math.round((state.value.done / state.value.total) * 100) : 0));
const progressLine = computed(() =>
    state.value.phase === `opening` && state.value.total > 2 ** 20 ? t(`viewer.file.progress`, { done: formatBytes(state.value.done), total: formatBytes(state.value.total) }) : ``,
);
</script>

<template>
    <div class="absolute inset-0 overflow-y-auto">
        <StatusScreen v-if="state.phase === `opening`" :title="t(`viewer.file.opening`, { name: manifest.title })" :line="progressLine" :progress="progress" />
        <StatusScreen v-else-if="state.phase === `failed` || broken" :title="t(`viewer.file.couldNotOpen`)" :line="t(`viewer.file.couldNotOpenLine`)" muted>
            <PrimaryButton @click="show">{{ t(`viewer.closed.retry`) }}</PrimaryButton>
        </StatusScreen>
        <div v-show="state.phase === `ready` && !broken" ref="element" />
    </div>
</template>
