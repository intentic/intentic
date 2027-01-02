<script setup lang="ts">
import { PLATFORM_SITE_ORIGIN } from "@intentic/constants";
import { useT } from "@intentic/ui/i18n";
import { ui } from "@intentic/ui/recipes";
import AppBrand from "@intentic/ui/src/components/brand/AppBrand.vue";
import type { Sender } from "../session";

// The thin bar over every page: who shared it (as the platform knows the account, never as the content claims), the
// page's title once it is decrypted, and the two things a visitor can always do: save what they see, report it.

const {
    sender,
    title = ``,
    canDownload = false,
    canReport = false,
    showFiles = false,
    downloadProgress,
} = defineProps<{
    sender?: Sender;
    title?: string;
    canDownload?: boolean;
    canReport?: boolean;
    // A folder on a narrow screen: its file list is a drawer this opens.
    showFiles?: boolean;
    // 0 to 100 while a download is being decrypted: a hairline along the bar's foot.
    downloadProgress?: number;
}>();
defineEmits<{ download: []; report: []; files: [] }>();
// What else can be done with what is open, which the view that opened it knows.
defineSlots<{ actions?: () => unknown }>();
const t = useT();
</script>

<template>
    <header class="relative flex min-h-14 shrink-0 items-center gap-1.5 border-b border-line px-2 pt-[env(safe-area-inset-top)] sm:gap-2 sm:px-3">
        <!-- From md up the folder's list is a sidebar, always shown. -->
        <button v-if="showFiles" type="button" :class="[ui.iconButton({ size: `lg` }), `md:hidden`]" :aria-label="t(`viewer.bar.files`)" @click="$emit(`files`)">
            <Icon name="bars" />
        </button>
        <a :href="PLATFORM_SITE_ORIGIN" target="_blank" rel="noopener" class="shrink-0 px-1.5 text-xl" aria-label="Intentic">
            <AppBrand shape="mark" class="!text-lotus" />
        </a>
        <div class="flex min-w-0 flex-1 flex-col justify-center py-2">
            <p v-if="title" class="truncate text-sm font-medium text-content">{{ title }}</p>
            <p class="truncate text-2xs text-subtle">
                <i18n-t v-if="sender && sender.name" keypath="viewer.bar.sharedBy" scope="global">
                    <template #name>
                        <span class="text-muted">{{ sender.name }}</span>
                    </template>
                    <template #intentic>
                        <a :href="PLATFORM_SITE_ORIGIN" target="_blank" rel="noopener" :class="ui.textButton({ inline: true })">Intentic</a>
                    </template>
                </i18n-t>
                <i18n-t v-else keypath="viewer.bar.sharedVia" scope="global">
                    <template #intentic>
                        <a :href="PLATFORM_SITE_ORIGIN" target="_blank" rel="noopener" :class="ui.textButton({ inline: true })">Intentic</a>
                    </template>
                </i18n-t>
            </p>
        </div>
        <slot name="actions" />
        <button
            v-if="canDownload"
            v-tooltip.bottom="t(`viewer.bar.download`)"
            type="button"
            :class="ui.iconButton({ size: `lg` })"
            :aria-label="t(`viewer.bar.download`)"
            @click="$emit(`download`)"
        >
            <Icon name="download" />
        </button>
        <button
            v-if="canReport"
            v-tooltip.bottom="t(`viewer.bar.report`)"
            type="button"
            :class="ui.iconButton({ size: `lg` })"
            :aria-label="t(`viewer.bar.report`)"
            @click="$emit(`report`)"
        >
            <Icon name="exclamation-circle" />
        </button>
        <div
            v-if="downloadProgress !== undefined"
            role="progressbar"
            :aria-label="t(`viewer.bar.download`)"
            :aria-valuenow="downloadProgress"
            aria-valuemin="0"
            aria-valuemax="100"
            class="absolute inset-x-0 -bottom-px h-0.5 origin-left bg-primary-500 transition-transform"
            :style="{ transform: `scaleX(${downloadProgress / 100})` }"
        />
    </header>
</template>
