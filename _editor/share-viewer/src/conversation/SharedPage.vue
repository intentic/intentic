<script setup lang="ts">
import { PAGE_MAX_HEIGHT, type Page } from "@intentic/sandbox-contract/events/requests";
import { PAGE_BRIDGE } from "@intentic/sandbox-contract/text/pages";
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";
import type { ConversationHost } from "./host";

// A page the agent showed, inline where its reply continues and named by the quiet caption it has in the chat
// (ChatPageView.vue). Its scripts run, sealed off from this page and the network.

const { page, host } = defineProps<{ page: Page; host: ConversationHost[`page`] }>();
const src = computed(() => host.src(page.path));
const frame = useTemplateRef<HTMLIFrameElement>(`frame`);

// Its frame is handed its content once, however often it says it has loaded.
let handed = false;
const onLoad = (): void => {
    if (!handed && frame.value !== null) {
        handed = true;
        host.loaded(frame.value, page.path);
    }
};

// It fits the height the page says it needs (its published copy reports it), up to the cap the agent set; until then, what
// the page measured when it was shown, else a modest box.
const SHORTEST = 48;
const UNTOLD = 320;
const told = ref<number>();
const height = computed(() => Math.min(page.height ?? PAGE_MAX_HEIGHT, Math.max(SHORTEST, told.value ?? page.measured ?? UNTOLD)));
const onMessage = (event: MessageEvent): void => {
    // A frame sandboxed without an origin speaks as `null`.
    if (event.origin !== `null` || event.source === null || event.source !== frame.value?.contentWindow) {
        return;
    }
    const { method, params } = (event.data ?? {}) as { method?: unknown; params?: { height?: unknown } };
    if (method === PAGE_BRIDGE.sizeChanged && typeof params?.height === `number` && Number.isFinite(params.height)) {
        told.value = Math.ceil(params.height);
    }
};
onMounted(() => window.addEventListener(`message`, onMessage));
onBeforeUnmount(() => window.removeEventListener(`message`, onMessage));
</script>

<template>
    <!-- Inset like the answer's own prose, so the page's left edge lines up with the words around it. -->
    <section v-if="src" class="flex w-full flex-col gap-1 px-3.5" :aria-label="page.title">
        <iframe
            ref="frame"
            :src="src"
            :title="page.title"
            sandbox="allow-scripts"
            referrerpolicy="no-referrer"
            loading="lazy"
            class="block w-full border-0"
            :style="{ height: `${height}px` }"
            @load="onLoad"
        />
        <p class="flex min-w-0 items-center gap-1.5 text-2xs text-subtle">
            <Icon name="globe" class="shrink-0 text-2xs" />
            <span class="min-w-0 truncate" v-tooltip.top.overflow="page.title">{{ page.title }}</span>
        </p>
    </section>
</template>
