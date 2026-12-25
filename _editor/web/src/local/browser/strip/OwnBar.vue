<!-- THE BAR OF A WINDOW WITH ONE THING IN IT that has no address of its own: a sandbox, or an app or a panel of one, taken out
     of the strip (the desktop app's browser/own_window.rs). A window like any other's: what it is, by whose mark, and the
     handle it is moved by. A web page's window has its address bar there instead (LocalBrowser.vue). -->
<script setup lang="ts">
import { SandboxLogo } from "@intentic/ui";
import type { LocalBrowserListed } from "../../../app/environments/localHost";

defineProps<{
    title: string;
    /** The sandbox it is of, once that is known. */
    box: LocalBrowserListed | undefined;
}>();
</script>

<template>
    <div data-window-bar class="flex h-10 shrink-0 items-center gap-2 bg-card pl-3 pr-2">
        <span v-if="box" class="flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-sm text-3xs">
            <SandboxLogo :image="box.image ?? null" :name="box.name" />
        </span>
        <span class="min-w-0 flex-1 truncate text-xs font-medium text-content">{{ title }}</span>
        <slot />
    </div>
</template>
