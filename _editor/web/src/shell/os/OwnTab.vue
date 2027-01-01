<!-- THE APP'S MAIN WINDOW ON INTENTIC OS (router/localRoutes.ts `osRoutes`): one page of the app's own, in a tab of Intentic
     Browser's that is called after it. Which page is the app's word (`intentic:navigate`), or a page's own way on: a new
     sandbox goes on as the process that makes it. There is no rail: the strip over it has every other tab. -->
<script setup lang="ts">
import { Stage } from "@intentic/ui";
import { computed, onMounted, onUnmounted, watch } from "vue";
import { RouterView, useRoute, useRouter } from "vue-router";
import { LOCAL_NAVIGATE_EVENT, takeEarlyNavigation } from "../../app/environments/local";
import { localHost } from "../../app/environments/localHost";
import ViewBoundary from "../../components/crash/ViewBoundary.vue";
import { navigatedPath } from "../../local/appEvents";
import { useFaceProcesses } from "../../models/processes/faceProcesses";
import { processTileOf } from "../../models/processes/processTiles";
import { useKeybindings } from "../../workbench/commands/useKeybindings";

const route = useRoute();
const router = useRouter();
useKeybindings();

const { list } = useFaceProcesses();
const shown = computed(() => {
    const [, page] = route.path.split(`/`);
    // A process's page is called after what it is about.
    const run = route.name === `local-process` ? list.value.find((report) => report.id === route.params[`id`]) : undefined;
    const title = run === undefined ? route.meta.title?.() : processTileOf(run).title;
    return page === undefined || title === undefined ? undefined : { page, title };
});
watch(
    () => [shown.value?.page, shown.value?.title],
    () => {
        if (shown.value !== undefined) {
            localHost().tab?.shows(shown.value.page, shown.value.title);
        }
    },
    { immediate: true },
);

const onNavigate = (event: Event): void => {
    const path = navigatedPath(event);
    if (path !== undefined && path !== route.fullPath) {
        void router.push(path);
    }
};
onMounted(() => {
    window.addEventListener(LOCAL_NAVIGATE_EVENT, onNavigate);
    // One said while the page still booted, kept for this moment (local.ts `holdEarlyNavigation`).
    const early = takeEarlyNavigation();
    if (early !== undefined) {
        onNavigate(new CustomEvent(LOCAL_NAVIGATE_EVENT, { detail: early.detail }));
    }
});
onUnmounted(() => window.removeEventListener(LOCAL_NAVIGATE_EVENT, onNavigate));
</script>

<template>
    <main id="main-content" tabindex="-1" class="h-screen bg-canvas text-content">
        <Stage :at="String(route.name)" class="h-full" view="h-full overflow-auto">
            <ViewBoundary :at="route.path"><RouterView /></ViewBoundary>
        </Stage>
    </main>
</template>
