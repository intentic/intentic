<!-- THE APPS OF A SANDBOX THE PERSON PINNED, on a new tab: its programs as any desktop has them, the ones that run first and
     with a dot under them, as in that sandbox's own dock (features/run/apps/AppDock.vue). Pressed, one is a tab, or its
     window where the sandbox runs on this computer. -->
<script setup lang="ts">
import { SandboxLogo } from "@intentic/ui";
import { computed } from "vue";
import type { LocalBrowserListed } from "../../../app/environments/localHost";
import AppMark from "../../../features/run/apps/AppMark.vue";
import { appPath } from "../sandboxPaths";

const { box } = defineProps<{ box: LocalBrowserListed }>();
const emit = defineEmits<{ go: [path: string] }>();

// Nothing runs in a sandbox that sleeps, whatever it last said.
const isRunning = (running: boolean | undefined): boolean => running === true && box.presence !== `asleep`;
const apps = computed(() => (box.apps ?? []).toSorted((left, right) => Number(isRunning(right.running)) - Number(isRunning(left.running))));
</script>

<template>
    <section class="flex max-w-full flex-col items-center gap-2" :aria-label="box.name">
        <span class="flex max-w-full items-center gap-1.5 text-xs text-muted" aria-hidden="true">
            <SandboxLogo :image="box.image ?? null" :name="box.name" :size="16" class="shrink-0" />
            <span class="truncate">{{ box.name }}</span>
        </span>
        <div class="flex max-w-[52.5rem] flex-wrap justify-center">
            <button
                v-for="app in apps"
                :key="app.key"
                type="button"
                class="pinned-app mx-1 flex w-28 cursor-pointer flex-col items-center gap-2.5 rounded-2xl px-1.5 py-2 focus-visible:outline-2 focus-visible:outline-primary-500"
                @click="emit(`go`, appPath(box.id, app))"
            >
                <span class="relative flex">
                    <AppMark :mark="app.mark" :name="app.name" :size="48" class="pinned-app-mark" />
                    <span v-if="isRunning(app.running)" class="absolute -bottom-2 left-1/2 size-1.5 -translate-x-1/2 rounded-full bg-success" data-running></span>
                </span>
                <span class="max-w-full truncate text-xs text-content">{{ app.name }}</span>
            </button>
        </div>
    </section>
</template>

<style scoped>
.pinned-app-mark {
    box-shadow: var(--wallpaper-card-drop, 0 1px 2px rgb(0 0 0 / 0.08));
    transition: transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.pinned-app:hover .pinned-app-mark {
    transform: translateY(-2px);
}

.pinned-app:active .pinned-app-mark {
    transform: scale(0.96);
}

:root[data-motion="reduced"] .pinned-app-mark {
    transition: none;
}
</style>
