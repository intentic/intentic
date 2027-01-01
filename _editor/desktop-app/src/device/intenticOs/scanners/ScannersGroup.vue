<script setup lang="ts">
import { Button, Row, RowGroup, RowNote, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { onBeforeUnmount, onMounted } from "vue";
import SignInForm from "../printers/SignInForm.vue";
import ScanForm from "./ScanForm.vue";
import { whereOf } from "./scannerCard";
import { closeScanner, lookForScanners, lookingForScanners, nearbyScanners, openScanner, openTo, stopLookingForScanners, table } from "./scanners";

// THE SCANNERS, plugged in and on the network, looked for as long as this is open. One is pressed to scan with it: it says what
// it can do, asks for a name and a password where it knows its people, and its form is under it.

const t = useT();
onMounted(() => void lookForScanners());
onBeforeUnmount(stopLookingForScanners);

const press = (address: string, name: string): void => {
    if (openScanner.value?.address === address) {
        closeScanner();
    } else {
        void openTo({ address, name });
    }
};
</script>

<template>
    <RowGroup :label="t(`desktop.os.scanners.title`)" :aria-busy="lookingForScanners">
        <template #actions>
            <span v-if="lookingForScanners" class="flex items-center gap-1.5 text-2xs text-subtle">
                <Icon name="spinner" spin aria-hidden="true" />{{ t(`desktop.os.printers.looking`) }}
            </span>
            <button v-else type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` })" @click="lookForScanners">
                {{ t(`desktop.os.printers.lookAgain`) }}
            </button>
        </template>
        <RowNote v-if="nearbyScanners.length === 0">{{ t(`desktop.os.scanners.help`) }}</RowNote>
        <Row
            v-for="scanner in nearbyScanners"
            :key="scanner.address"
            icon="scan"
            :title="scanner.name"
            :description="whereOf(scanner)"
            one-line
            indent
            :data-scanner="scanner.address"
        >
            <!-- The name and the password it asks for have a Cancel of their own. -->
            <template v-if="openScanner?.address !== scanner.address || openScanner.asks === undefined" #control>
                <Button
                    size="small"
                    :tier="openScanner?.address === scanner.address ? `quiet` : `boring`"
                    :label="openScanner?.address === scanner.address ? t(`ui.action.close`) : t(`desktop.os.scanners.open`)"
                    :aria-label="openScanner?.address === scanner.address ? undefined : t(`desktop.os.scanners.openOf`, { name: scanner.name })"
                    :aria-expanded="openScanner?.address === scanner.address"
                    :disabled="table.scanning"
                    @click="press(scanner.address, scanner.name)"
                />
            </template>
            <template v-if="openScanner?.address === scanner.address" #below>
                <SignInForm
                    v-if="openScanner.asks"
                    :name="scanner.name"
                    :wrong="openScanner.asks.wrong"
                    :busy="openScanner.busy"
                    @login="(login) => openTo(scanner, login)"
                    @cancel="closeScanner"
                />
                <ScanForm v-else-if="openScanner.can" :can="openScanner.can" />
                <p v-else class="flex items-center gap-1.5 pb-1 text-2xs text-subtle" role="status">
                    <Icon name="spinner" spin aria-hidden="true" />{{ t(`desktop.os.scanners.asking`) }}
                </p>
            </template>
        </Row>
    </RowGroup>
</template>
