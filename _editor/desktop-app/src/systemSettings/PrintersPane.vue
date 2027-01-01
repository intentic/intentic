<script setup lang="ts">
import { RowGroup } from "@intentic/ui";
import { usePollWhile } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted } from "vue";
import AddPrinter from "../device/intenticOs/printers/AddPrinter.vue";
import PrinterRow from "../device/intenticOs/printers/PrinterRow.vue";
import { waitingOf } from "../device/intenticOs/printers/printerCard";
import { loadPrinters, lookError, printerError, printers, printersError, stopSigningIn } from "../device/intenticOs/printers/printers";
import ScannedPages from "../device/intenticOs/scanners/ScannedPages.vue";
import { closeScanner, scannerError, table } from "../device/intenticOs/scanners/scanners";
import ScannersGroup from "../device/intenticOs/scanners/ScannersGroup.vue";
import { followOnScreen, onScreen } from "../onScreen";
import SettingFailure from "./SettingFailure.vue";

// PRINTERS AND SCANNERS (device/intenticOs/printers/, device/intenticOs/scanners/): the printers added here, the preferred one
// first; the scanners that are near, and what was scanned and is in no file yet; and adding a printer.

const t = useT();
onMounted(followOnScreen);
onBeforeUnmount(() => {
    stopSigningIn();
    closeScanner();
});

const list = computed(() => printers.value?.printers ?? []);
/* WHAT DID NOT WORK stands over the rows it is about. */
const refused = computed({
    get: () => printerError.value?.reason,
    set: () => (printerError.value = undefined),
});
const notAdded = computed(() => printerError.value?.what === `add`);

const notScanned = computed({
    get: () => scannerError.value?.reason,
    set: () => (scannerError.value = undefined),
});

const REFRESH_EVERY_MS = 3000;
/** Something is on its way to paper, or waits for paper, a cable or a switch. */
const unsettled = computed(() => list.value.some((printer) => waitingOf(printer).length > 0 || printer.state !== `ready`));
// allow(product-polling): the printing system pushes nothing to this window when a page is out or paper is in; read only while this section is open, on screen, and a printer is not simply ready
usePollWhile(unsettled, { everyMs: REFRESH_EVERY_MS, check: loadPrinters, immediate: false, visible: onScreen });
</script>

<template>
    <div class="flex flex-col gap-6">
        <SettingFailure v-model="printersError" :title="t(`desktop.os.printers.couldNot.read`)" />
        <SettingFailure
            v-if="printerError && !notAdded"
            v-model="refused"
            :title="t(`desktop.os.printers.couldNot.${printerError.what}`, { name: printerError.name })"
        />
        <template v-if="printers">
            <RowGroup v-if="list.length > 0">
                <PrinterRow v-for="printer in list" :key="printer.id" :printer="printer" :among="list.length > 1" />
            </RowGroup>
            <SettingFailure
                v-if="scannerError"
                v-model="notScanned"
                :title="t(`desktop.os.scanners.couldNot.${scannerError.what}`, { name: scannerError.name })"
            />
            <ScannersGroup />
            <ScannedPages v-if="table.pages.length > 0 || table.scanning" />
            <SettingFailure v-if="printerError && notAdded" v-model="refused" :title="t(`desktop.os.printers.couldNot.add`, { name: printerError.name })" />
            <SettingFailure v-model="lookError" :title="t(`desktop.os.printers.couldNot.look`)" />
            <AddPrinter />
        </template>
    </div>
</template>
