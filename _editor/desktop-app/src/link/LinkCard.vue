<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, onUnmounted, shallowRef } from "vue";
import { dragWindow } from "../dragWindow";
import { LINK_EVENT, linkCardAct, readLink, secure, securityWords, shownAddress, titleOf, type LinkShown } from "./link";

/* THE LINK CARD'S STRIP (src-tauri/src/windows/link_card.rs, link.ts words it): the card's title bar, over the web page a
   link opened on Intentic OS's screen. Back, what the page is and where, Open in browser while a sandbox is docked (the
   page goes on in that sandbox's browser and the card goes), and Close. The page is another webview under this one; the
   app tells this one what it shows. */

const { initial } = defineProps<{ initial: LinkShown }>();

const t = useT();
const shown = shallowRef<LinkShown>(initial);

const heard = (): void => {
    const next = readLink();
    if (next !== undefined) {
        shown.value = next;
    }
};

const title = computed(() => titleOf(shown.value));
const address = computed(() => shownAddress(shown.value.url));

const back = (): void => {
    if (shown.value.back) {
        void linkCardAct(`back`);
    }
};
const close = (): void => {
    void linkCardAct(`close`);
};
const toBrowser = (): void => {
    void linkCardAct(`browser`);
};

const onKey = (event: KeyboardEvent): void => {
    if (event.key === `Escape`) {
        close();
    }
};

onMounted(() => {
    // What the app said while this page was loading is on the window already: read now, then heard as it changes.
    heard();
    window.addEventListener(LINK_EVENT, heard);
    window.addEventListener(`keydown`, onKey);
});
onUnmounted(() => {
    window.removeEventListener(LINK_EVENT, heard);
    window.removeEventListener(`keydown`, onKey);
});
</script>

<template>
    <!-- The strip is the title bar: every press on it that isn't a button moves the card (dragWindow.ts). -->
    <header
        class="flex h-dvh items-center gap-2 border-b border-line bg-canvas px-2 text-content select-none"
        :aria-label="t(`desktop.link.label`)"
        @mousedown="dragWindow($event)"
    >
        <button
            type="button"
            :class="ui.iconButton({ size: `lg` })"
            :disabled="!shown.back"
            :aria-label="t(`desktop.link.back`)"
            v-tooltip.bottom="t(`desktop.link.back`)"
            data-test="link-back"
            @click="back"
        >
            <Icon name="arrow-left" />
        </button>
        <div class="flex min-w-0 flex-1 flex-col justify-center leading-tight">
            <span class="truncate text-sm font-semibold" data-test="link-title">{{ title }}</span>
            <span class="flex min-w-0 items-center gap-1 text-2xs text-subtle" :title="shown.url">
                <Icon v-if="shown.loading" name="spinner" class="shrink-0 animate-spin" :aria-label="t(`desktop.link.loading`)" />
                <Icon
                    v-else
                    :name="secure(shown.url) ? `lock` : `unlock`"
                    class="shrink-0"
                    :class="{ 'text-danger': !secure(shown.url) }"
                    :aria-label="securityWords(shown.url)"
                />
                <span class="truncate" data-test="link-address">{{ address }}</span>
            </span>
        </div>
        <button
            v-if="shown.browser === true"
            type="button"
            :class="ui.iconButton({ size: `lg` })"
            :aria-label="t(`desktop.link.openInBrowser`)"
            v-tooltip.bottom="t(`desktop.link.toBrowser`)"
            data-test="link-browser"
            @click="toBrowser"
        >
            <Icon name="external-link" />
        </button>
        <button
            type="button"
            :class="ui.iconButton({ size: `lg` })"
            :aria-label="t(`ui.action.close`)"
            v-tooltip.bottom="t(`ui.action.close`)"
            data-test="link-close"
            @click="close"
        >
            <Icon name="times" />
        </button>
    </header>
</template>
