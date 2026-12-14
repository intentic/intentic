<script setup lang="ts">
import type { FrameFile } from "../frame/rewrite";

// A shared HTML page, or a folder's site, in the opaque frame (frame.html, src/frame/frame.ts). Never allow-same-origin:
// the page's scripts run, but in an origin of their own, with no way into this page, which holds the link's key. The
// files go over once, by postMessage, when the frame has loaded; a new page is a new frame.

const { entry, files } = defineProps<{ entry: string; files: readonly FrameFile[] }>();

const FRAME_SANDBOX = `allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads`;

let sent = false;
const onLoad = (event: Event): void => {
    const frame = event.currentTarget;
    if (sent || !(frame instanceof HTMLIFrameElement)) {
        return;
    }
    sent = true;
    // `*`: the frame's origin is opaque, so there is no origin to name; the frame takes only its parent's first message.
    frame.contentWindow?.postMessage({ entry, files: files.map((file) => ({ path: file.path, type: file.type, bytes: file.bytes })) }, `*`);
};
</script>

<template>
    <iframe src="/frame.html" :sandbox="FRAME_SANDBOX" referrerpolicy="no-referrer" class="absolute inset-0 size-full border-0 bg-white" :title="entry" @load="onLoad" />
</template>
