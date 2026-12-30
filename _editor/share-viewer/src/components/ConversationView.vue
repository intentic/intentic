<script setup lang="ts">
import { formatBytes } from "@intentic/ui/format";
import { registerCatalog, useT } from "@intentic/ui/i18n";
import { type SharePayload, SharePayloadSchema } from "@intentic/sandbox-contract/events/transcript";
import { SHARE_CONVERSATION_ENTRY, type ShareManifest } from "@intentic/sandbox-contract/schemas/share-link";
import { appCatalog } from "@intentic/web/app/i18n";
import { computed, onMounted, ref, shallowRef } from "vue";
import { useBlobUrls } from "../blobUrl";
import { isHtmlPath, targetOf } from "../frame/rewrite";
import { useOpening } from "../opening";
import type { ShareSession } from "../session";
import PrimaryButton from "./PrimaryButton.vue";
import SharedConversation from "./SharedConversation.vue";
import StatusScreen from "./StatusScreen.vue";

// A shared conversation: its payload (conversation.json) and its pictures and pages (files/...) are decrypted here, then
// drawn (SharedConversation.vue) with a host that names each picture's blob: URL and frames each page in the opaque
// frame, as a shared HTML page is.

const { session, manifest } = defineProps<{ session: ShareSession; manifest: ShareManifest }>();
const t = useT();

const broken = ref(false);
const { state, open } = useOpening(session);
const blobUrl = useBlobUrls();
const payload = shallowRef<SharePayload>();
const pictures = new Map<string, string>();
let files: ReadonlyMap<string, Uint8Array> = new Map();

const FRAME_SRC = `/frame.html`;

const show = async (): Promise<void> => {
    broken.value = false;
    await open(() => manifest.files);
    if (state.value.phase !== `ready`) {
        return;
    }
    files = state.value.bytes;
    const entry = files.get(SHARE_CONVERSATION_ENTRY);
    let json: unknown;
    try {
        json = JSON.parse(new TextDecoder().decode(entry ?? new Uint8Array()));
    } catch {
        // the payload's own schema below reports it as unreadable.
        json = undefined;
    }
    const parsed = SharePayloadSchema.safeParse(json);
    if (!parsed.success) {
        broken.value = true;
        return;
    }
    const types = new Map(manifest.files.map((file) => [file.path, file.type]));
    for (const [path, bytes] of files) {
        if (path !== SHARE_CONVERSATION_ENTRY && !isHtmlPath(path, types.get(path))) {
            pictures.set(path, blobUrl(bytes, types.get(path) ?? ``));
        }
    }
    // The chat's components it draws with translate their own labels.
    await registerCatalog(appCatalog);
    payload.value = parsed.data;
};

const host = {
    picture: (path: string) => pictures.get(path),
    page: {
        src: (path: string) => (files.has(path) ? FRAME_SRC : undefined),
        loaded: (frame: HTMLIFrameElement, path: string) => {
            const bytes = files.get(path);
            if (bytes !== undefined) {
                // `*`: the frame's origin is opaque; it takes only its parent's first message.
                frame.contentWindow?.postMessage({ entry: targetOf(path), files: [{ path, type: `text/html`, bytes }] }, `*`);
            }
        },
    },
};

onMounted(() => void show());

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
        <SharedConversation v-else-if="payload" :payload="payload" :host="host" />
    </div>
</template>
