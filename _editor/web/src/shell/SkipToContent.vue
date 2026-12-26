<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { embedded } from "../app/environments/nativeApp";

const t = useT();
// Inside the Android app the content is all there is, and a WebView given the focus back puts it on the page's first
// link: this one stood over the page's header each time the app came to the front (2026-12-26).
const skips = !embedded();
const focusContent = (): void => {
    document.getElementById(`main-content`)?.focus();
};
</script>

<template>
    <!-- The shadow only once it is in view: parked above the window, `shadow-lg` reached 20px down past its top edge and
         drew a grey smudge over every screen's top bar. -->
    <a
        v-if="skips"
        href="#main-content"
        class="fixed left-3 top-3 z-100 -translate-y-[calc(100%+1rem)] rounded-md bg-card px-4 py-3 font-medium text-content focus:translate-y-0 focus:shadow-lg"
        @click.prevent="focusContent"
    >{{ t(`shell.skipToContent`) }}</a>
</template>
