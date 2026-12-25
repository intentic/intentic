<script setup lang="ts">
import { SegmentedControl } from "@intentic/extension-ui";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import SheetGrid from "./SheetGrid.vue";
import type { SheetRows } from "./sheetProtocol";
import { createSheetWorkerClient } from "./sheetWorkerClient";
import { t } from "./i18n.js";
import ViewerStatus from "./load/ViewerStatus.vue";
import { useViewerLoad } from "./load/useViewerLoad.js";

/* XLSX preview: transfers a workbook to a dedicated worker, which parses it once and hands back the selected sheet's VALUES. */

const { blob } = defineProps<{ blob: Blob }>();

const sheets = ref<readonly string[]>([]);
const active = ref(``);
const activeRows = ref<SheetRows>([]);
// One sequence for the file and the sheet picked in it: a new file or a new pick each supersedes whatever was still
// loading, so a sheet answered by a workbook since replaced, or a pick since changed, is dropped.
const { loading, error, stale, start, drawn } = useViewerLoad(() => t(`sheetViewer.couldNotRead`));
let client: ReturnType<typeof createSheetWorkerClient> | undefined;

const tabOptions = computed(() => sheets.value.map((name) => ({ label: name, value: name })));
// Reading one sheet of the workbook already loaded. `keep` is a refresh's: the rows on screen stay until the new ones
// arrive, rather than the grid emptying under the reader.
const readSheet = async (name: string, target: NonNullable<typeof client>, isLatest: () => boolean, keep: boolean): Promise<void> => {
    if (!keep) {
        active.value = name;
        activeRows.value = [];
    }
    const rows = await target.render(name);
    if (!isLatest()) {
        return;
    }
    active.value = name;
    activeRows.value = rows;
};

const select = (name: string): void => {
    const target = client;
    if (target !== undefined) {
        void start((isLatest) => readSheet(name, target, isLatest, false));
    }
};

// A refresh (the workbook rewritten while open) keeps the sheet the reader is on, and the grid on screen, until the new
// workbook has loaded; one that fails to load leaves them as they were (useViewerLoad's `stale`).
const render = (source: Blob): Promise<void> => {
    const refresh = drawn();
    return start(async (isLatest) => {
        if (!refresh) {
            client?.close();
            client = undefined;
            sheets.value = [];
            active.value = ``;
            activeRows.value = [];
        }
        const buffer = await source.arrayBuffer();
        if (!isLatest()) {
            return;
        }
        const { default: SheetWorker } = await import(`./sheetWorker?worker`);
        if (!isLatest()) {
            return;
        }
        const next = createSheetWorkerClient(async () => new SheetWorker());
        let names: readonly string[];
        try {
            names = await next.load(buffer);
        } catch (caught) {
            next.close();
            throw caught;
        }
        if (!isLatest()) {
            next.close();
            return;
        }
        client?.close();
        client = next;
        const shown = refresh && names.includes(active.value) ? active.value : names[0];
        sheets.value = names;
        if (shown !== undefined) {
            await readSheet(shown, next, isLatest, refresh);
        } else {
            active.value = ``;
            activeRows.value = [];
        }
    });
};

onMounted(() => void render(blob));
watch(
    () => blob,
    (next) => void render(next),
);
onBeforeUnmount(() => client?.close());
</script>

<template>
    <div class="flex h-full min-h-0 flex-col">
        <!-- A workbook's sheets are its parts, so they are tabs, and the strip is the bar: its line is the bar's foot, and it scrolls. -->
        <SegmentedControl
            v-if="sheets.length > 1"
            v-model="active"
            size="xs"
            variant="underline"
            :options="tabOptions"
            class="shrink-0 px-4 pt-1.5"
            @update:model-value="select"
        />
        <div class="min-h-0 flex-1">
            <ViewerStatus :loading="loading" :error="error" :stale="stale">
                <SheetGrid :key="active" :rows="activeRows">
                    <template #empty>{{ t(`sheetViewer.sheetEmpty`) }}</template>
                </SheetGrid>
            </ViewerStatus>
        </div>
    </div>
</template>
