<!-- A PAGE PRINTED (the app's browser/printing.rs): its sheet, and once that is answered a word over the page that it went to
     the printer, with the way back for as long as that is there. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import type { IntenticOsPrinter, IntenticOsPrintOptions } from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import { Button, usePollWhile } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { onBeforeUnmount, ref, shallowRef, watch } from "vue";
import type { LocalBrowserHost, LocalPrinting } from "../../../app/environments/localHost";
import PrintSheet from "./PrintSheet.vue";

const { host, printing } = defineProps<{ host: Pick<LocalBrowserHost, `prints` | `focusPage`>; printing: LocalPrinting | undefined }>();

const t = useT();

/* WHAT BECAME OF THE LAST ONE. */
const SAID_MS = 8_000;
const OVER_MS = 3_000;
const sent = shallowRef<{ readonly job?: number; readonly says: string }>();
let going: ReturnType<typeof setTimeout> | undefined;
const say = (now: { readonly job?: number; readonly says: string }, forMs: number): void => {
    clearTimeout(going);
    sent.value = now;
    going = setTimeout(() => (sent.value = undefined), forMs);
};

/* ITS ANSWER, after which the page has the keyboard again. */
const print = async (id: number, options: IntenticOsPrintOptions, printer: string): Promise<void> => {
    const { job } = await host.prints.print(id, options);
    say({ job, says: t(`local.browser.print.sent`, { printer }) }, SAID_MS);
    await host.focusPage();
};
const save = async (id: number): Promise<void> => {
    await host.prints.save(id);
    await host.focusPage();
};
const leave = async (id: number): Promise<void> => {
    await host.prints.end(id);
    await host.focusPage();
};
const takeBack = async (job: number): Promise<void> => {
    clearTimeout(going);
    try {
        await host.prints.cancel(job);
        say({ says: t(`local.browser.print.cancelled`) }, OVER_MS);
    } catch (error) {
        say({ says: errorMessage(error) }, SAID_MS);
    }
};
/* THE PRINTERS. Read as something is to be printed, and again while its sheet is up: one runs out of paper, or is added. And
   for a moment after, since a file no printer can read is only found out once it is there. */
const LOOKS_MS = 4_000;
/** One that does not answer at once is not waited for: there is the PDF. */
const WAITS_MS = 1_500;
const printers = shallowRef<readonly IntenticOsPrinter[]>();
const trouble = ref<string>();
const isLate = ref(false);
const look = async (): Promise<void> => {
    try {
        printers.value = (await host.prints.printers())?.printers ?? [];
        trouble.value = undefined;
        const failed = printers.value.flatMap(({ jobs }) => jobs).find(({ id }) => id === sent.value?.job)?.failed;
        if (failed) {
            say({ says: t(`local.browser.print.failed.${failed}`) }, SAID_MS);
        }
    } catch (error) {
        trouble.value = errorMessage(error);
    }
};
let waits: ReturnType<typeof setTimeout> | undefined;
watch(
    () => printing?.id,
    (id) => {
        clearTimeout(waits);
        isLate.value = false;
        if (id !== undefined) {
            sent.value = undefined;
            waits = setTimeout(() => (isLate.value = true), WAITS_MS);
        }
    },
    { immediate: true, flush: `sync` },
);
// allow(product-polling): no printer says anything by itself to `ic`, and this is asked only while a sheet is up or was just answered
usePollWhile(() => printing !== undefined || sent.value?.job !== undefined, { everyMs: LOOKS_MS, check: look });

onBeforeUnmount(() => {
    clearTimeout(waits);
    clearTimeout(going);
});
</script>

<template>
    <PrintSheet
        v-if="printing && (printers !== undefined || trouble !== undefined || isLate)"
        :key="printing.id"
        :prints="host.prints"
        :printing="printing"
        :printers="printers ?? []"
        :trouble="trouble"
        :print="print"
        :save="save"
        :leave="leave"
    />
    <div
        v-else-if="sent"
        data-over-page
        class="ui-panel absolute bottom-5 left-1/2 z-40 flex w-max max-w-[min(32rem,calc(100%-2rem))] -translate-x-1/2 items-center gap-2 rounded-2xl py-1 pr-1 pl-4 text-xs"
        role="status"
    >
        <span class="min-w-0 py-1.5" :class="sent.job === undefined ? `pr-3` : `truncate`">{{ sent.says }}</span>
        <Button v-if="sent.job !== undefined" size="small" tier="quiet" :label="t(`ui.action.cancel`)" @click="takeBack(sent.job)" />
    </div>
</template>
