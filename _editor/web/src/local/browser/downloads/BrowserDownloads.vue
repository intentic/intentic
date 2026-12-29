<!-- THIS BROWSER'S DOWNLOADS (the app's browser/downloads.rs): a button beside the address bar from the first one on, its ring
     how far they all are, and the list under it, which the browser's menu and Ctrl+J open too. A private window lists its
     own, and sends none to a sandbox. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { AnchoredOverlay, Button, Icon, ProgressRing, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import type { LocalBrowserDownload, LocalBrowserHost } from "../../../app/environments/localHost";
import { ringPercent, underway } from "../../../models/downloads/arriving";
import DownloadRow from "./DownloadRow.vue";
import { arrivingOf, type SendPlace } from "./localDownloads";

const { host, closed, places, menu } = defineProps<{
    host: LocalBrowserHost;
    // A private window's.
    closed: boolean;
    // Where they can be sent.
    places: readonly SendPlace[];
    // What the list opens from while there is no button of its own.
    menu: HTMLElement | undefined;
}>();

const t = useT();
// None where the system's engine says nothing of them.
const list = shallowRef<readonly LocalBrowserDownload[]>();
const isListed = computed(() => list.value !== undefined);
const arriving = computed(() => (list.value ?? []).map(arrivingOf));
const ring = computed(() => ringPercent(arriving.value));
const count = computed(() => underway(arriving.value).length);
const label = computed(() =>
    count.value === 0 ? t(`browsers.tools.downloads`) : t(`browsers.tools.downloading`, { count: count.value }, count.value),
);

const button = useTemplateRef<HTMLElement>(`button`);
const shown = ref(false);
const failed = ref<string>();
const open = (): void => {
    failed.value = undefined;
    shown.value = isListed.value;
};
const run = async (made: Promise<void>, done = false): Promise<void> => {
    failed.value = undefined;
    try {
        await made;
        shown.value = !done;
    } catch (error) {
        failed.value = errorMessage(error);
    }
};
const act = (id: number, does: Parameters<LocalBrowserHost[`actOnDownload`]>[1]): void =>
    void run(host.actOnDownload(id, does), does === `open` || does === `folder`);
const connect = (): void => void run(host.connectSandbox(), true);

// Whether the sandbox this computer came with files what arrives; it is told of with the list.
const filing = ref<Awaited<ReturnType<LocalBrowserHost[`filing`]>>>();
const hear = (now: readonly LocalBrowserDownload[] | undefined): void => {
    list.value = now;
    void host.filing().then((is) => (filing.value = is));
};
const read = async (): Promise<void> => hear(await host.downloads());
// Intentic OS's one window turns from the reader's tabs to the private ones and back.
watch(() => closed, read);
let stop = (): void => {};
onMounted(() => {
    stop = host.onDownloads(hear);
    void read();
});
onBeforeUnmount(() => stop());

// The last of what the button is there for.
const newest = computed(() => Math.max(0, ...(list.value ?? []).filter(({ isNew }) => isNew).map(({ id }) => id)));

defineExpose({ open, isListed, newest });
</script>

<template>
    <button
        v-if="list?.some(({ isNew }) => isNew)"
        ref="button"
        type="button"
        :class="ui.iconButton({ size: `md`, round: true, on: shown }, `relative`)"
        aria-haspopup="dialog"
        :aria-expanded="shown"
        :aria-label="label"
        v-tooltip.bottom="shown ? undefined : label"
        @click="shown ? (shown = false) : open()"
    >
        <Icon name="download" class="text-xs" :class="ring === undefined ? `` : `text-link`" />
        <ProgressRing v-if="ring !== undefined" :value="ring" :size="24" class="pointer-events-none absolute inset-0 m-auto text-link" />
    </button>
    <AnchoredOverlay v-model="shown" :anchor="button ?? menu" side="bottom" cross="end">
        <div class="flex w-96 max-w-[90vw] flex-col gap-1 p-2" role="dialog" :aria-label="t(`browsers.tools.downloads`)">
            <div class="flex h-7 items-center justify-between gap-2 pl-1.5">
                <span class="text-xs font-medium text-content">{{ t(`browsers.tools.downloads`) }}</span>
                <Button
                    v-if="list?.some(({ state }) => state !== `going`)"
                    size="small"
                    tier="quiet"
                    :label="t(`ui.action.clear`)"
                    @click="run(host.clearDownloads())"
                />
            </div>
            <div v-if="filing === `offer`" class="mb-1 flex items-center justify-between gap-2 border-b border-line-subtle px-1.5 pb-2" data-filing-offer>
                <span class="text-xs text-content">{{ t(`downloads.filing.offer`) }}</span>
                <Button tier="accent" size="small" :label="t(`downloads.filing.tryIt`)" @click="run(host.openFiling(), true)" />
            </div>
            <p v-if="list?.length === 0" class="px-1.5 pb-1 text-2xs text-muted">{{ t(`browsers.tools.noDownloads`) }}</p>
            <ul v-else class="flex max-h-96 flex-col overflow-y-auto">
                <DownloadRow
                    v-for="download in list"
                    :key="download.id"
                    :download="download"
                    :places="closed ? undefined : places"
                    @act="(does) => act(download.id, does)"
                    @send="(at) => run(host.sendDownload(download.id, at))"
                    @connect="connect"
                    @file="(folder) => run(host.fileDownload(download.id, folder))"
                />
            </ul>
            <Button v-if="filing === `on` || filing === `off`" tier="quiet" size="small" class="self-end" :label="t(`downloads.filing.settings`)" @click="run(host.openFiling(), true)">
                <template #icon><Icon name="cog" /></template>
            </Button>
            <p v-if="failed" class="px-1.5 text-2xs text-danger" role="alert">{{ failed }}</p>
        </div>
    </AnchoredOverlay>
</template>
