<!-- THE WAY TO WHAT ARRIVED, the same button and list in the head of Files and on the sandbox's browser: a ring around it while
     anything is on its way. A sandbox that lists none (one not updated yet) has no button. -->
<script setup lang="ts">
import { Icon, ProgressRing, ResponsiveOverlay, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { basename } from "@intentic/ui/path";
import { computed, ref, useTemplateRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { hasDownloads, useDownloads } from "../../../models/downloads/useDownloads";
import { tellArrivedInstallers } from "../../../models/install/arrivedInstallers";
import { askInstall, canInstall } from "../../../models/install/installAsk";
import { isPage } from "../../../lib/routes/links";
import DownloadsList from "./DownloadsList.vue";
import FilingDialog from "./FilingDialog.vue";

const { size = `md`, round = false, cross = `end` } = defineProps<{ size?: `md` | `xl`; round?: boolean; cross?: `start` | `end` }>();
const open = defineModel<boolean>("open", { default: false });

const t = useT();
const { files, arriving, ring } = useDownloads();
tellArrivedInstallers(files);
const label = computed(() =>
    arriving.value.length === 0
        ? t(`browsers.tools.downloads`)
        : t(`browsers.tools.downloading`, { count: arriving.value.length }, arriving.value.length),
);

// Asked for by the page's address, which the PC's own browser opens here (the desktop app's browser/downloads/filed.rs). An
// installer pressed there is its sheet; to a reader who cannot install, the list with it.
const route = useRoute();
const router = useRouter();
const asks = (key: string): unknown => (isPage(route, `workspace`) ? route.query[key] : undefined);
watch(
    [() => asks(`show`) === `downloads`, () => asks(`install`), canInstall],
    ([shows, installer, can]) => {
        const installs = can && typeof installer === `string`;
        if (!shows && !installs) {
            return;
        }
        open.value = !installs;
        if (installs) {
            askInstall({ path: installer, name: basename(installer) });
        }
        void router.replace({ query: { ...route.query, show: undefined, ...(installs ? { install: undefined } : {}) } });
    },
    { immediate: true },
);

// Over the page rather than in the list, which closes under it.
const filing = ref(false);
const openFiling = (): void => {
    open.value = false;
    filing.value = true;
};

const trigger = useTemplateRef<HTMLElement>(`trigger`);
// The list gives way to the panel, which hangs off the button that is still there.
const send = (sendTo: (from?: HTMLElement) => void): void => {
    open.value = false;
    sendTo(trigger.value ?? undefined);
};
</script>

<template>
    <template v-if="hasDownloads">
        <button
            ref="trigger"
            type="button"
            :class="ui.iconButton({ size, round, on: open }, `relative`)"
            aria-haspopup="dialog"
            :aria-expanded="open"
            :aria-label="label"
            v-tooltip.bottom="open ? undefined : label"
            data-downloads-button
            @click="open = !open"
        >
            <Icon name="download" :class="[size === `xl` ? `text-base` : round ? `text-xs` : `text-sm`, ring === undefined ? `` : `text-link`]" />
            <ProgressRing v-if="ring !== undefined" :value="ring" :size="24" class="pointer-events-none absolute inset-0 m-auto text-link" />
        </button>
        <ResponsiveOverlay
            v-model="open"
            :anchor="trigger ?? undefined"
            :header="t(`browsers.tools.downloads`)"
            side="bottom"
            :cross="cross"
            panel-class="w-96 max-w-[90vw] p-2"
            titled
        >
            <DownloadsList @done="open = false" @send="send" @filing="openFiling" />
        </ResponsiveOverlay>
        <FilingDialog v-model:open="filing" />
    </template>
</template>
