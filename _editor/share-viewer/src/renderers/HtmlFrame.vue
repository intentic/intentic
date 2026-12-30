<script setup lang="ts">
import * as z from "zod/mini";
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";
import { type FrameFile, isHtmlPath, splitTarget, targetOf } from "../frame/rewrite";

// A shared HTML page, or a folder's site, in the opaque frame (frame.html, src/frame/frame.ts). Never allow-same-origin:
// the page's scripts run, but in an origin of their own, with no way into this page, which holds the link's key. The
// files go over once, by postMessage, when the frame has loaded; a new page is a new frame.

const { entry, files } = defineProps<{ entry: string; files: readonly FrameFile[] }>();

const FRAME_SANDBOX = `allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads`;

// The page drawn, as a link names it (`docs/a.html#setup`). A link to another page of the site replaces the frame, as a
// browser replaces the document: written into the same window, a script both pages load would find its own `const`s
// already declared, and not run.
const target = ref(targetOf(entry));
const drawn = ref(0);
const show = (next: string): void => {
    target.value = next;
    drawn.value += 1;
};

const frame = useTemplateRef(`frame`);
let sent: HTMLIFrameElement | undefined;
const onLoad = (): void => {
    if (frame.value === null || sent === frame.value) {
        return;
    }
    sent = frame.value;
    // `*`: the frame's origin is opaque, so there is no origin to name; the frame takes only its parent's first message.
    sent.contentWindow?.postMessage({ entry: target.value, files: files.map((file) => ({ path: file.path, type: file.type, bytes: file.bytes })) }, `*`);
};

// The page's own scripts may ask too: all they can have is another page of the set they are part of.
const PageRequestSchema = z.object({ openPage: z.string() });
const pages = computed(() => new Set(files.filter((file) => isHtmlPath(file.path, file.type)).map((file) => file.path)));
const onMessage = (event: MessageEvent): void => {
    const asked = event.source !== null && event.source === frame.value?.contentWindow ? PageRequestSchema.safeParse(event.data) : undefined;
    if (asked?.success !== true || !pages.value.has(splitTarget(asked.data.openPage).path)) {
        return;
    }
    // No address is given: the one in the bar holds the link's key, and stays.
    window.history.pushState({ sharedPage: asked.data.openPage }, ``);
    show(asked.data.openPage);
};

// Back and forward go through the site's pages; an entry that names none is the page the reader opened.
const HistoryStateSchema = z.object({ sharedPage: z.string() });
const onPopState = (event: PopStateEvent): void => {
    const state = HistoryStateSchema.safeParse(event.state);
    show(state.success && pages.value.has(splitTarget(state.data.sharedPage).path) ? state.data.sharedPage : targetOf(entry));
};

onMounted(() => {
    window.addEventListener(`message`, onMessage);
    window.addEventListener(`popstate`, onPopState);
});
onBeforeUnmount(() => {
    window.removeEventListener(`message`, onMessage);
    window.removeEventListener(`popstate`, onPopState);
});
</script>

<template>
    <iframe
        :key="drawn"
        ref="frame"
        src="/frame.html"
        :sandbox="FRAME_SANDBOX"
        referrerpolicy="no-referrer"
        class="absolute inset-0 size-full border-0 bg-white"
        :title="splitTarget(target).path"
        @load="onLoad"
    />
</template>
