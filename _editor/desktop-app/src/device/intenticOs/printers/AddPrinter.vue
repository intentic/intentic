<script setup lang="ts">
import type { IntenticOsNearbyPrinter } from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import { Button, Row, RowGroup, RowNote, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { onBeforeUnmount, onMounted, ref } from "vue";
import { hostOf } from "./printerCard";
import { addingPrinter, addPrinter, lookForPrinters, lookingForPrinters, nearbyPrinters, stopLookingForPrinters } from "./printers";

// ADD A PRINTER: what is on the network and plugged in, looked for as long as this is open, and an address for one that no
// look finds (another network, a printer that does not say it is there).

const t = useT();
onMounted(() => void lookForPrinters());
onBeforeUnmount(stopLookingForPrinters);

const aboutOf = (printer: IntenticOsNearbyPrinter): string => {
    if (printer.works === `no`) {
        return t(`desktop.os.printers.noDriver`);
    }
    const host = hostOf(printer);
    const where = t(`desktop.os.printers.${printer.connection}`);
    return host === undefined ? where : `${where} · ${host}`;
};

const typed = ref(``);
const addTyped = async (): Promise<void> => {
    const address = typed.value.trim();
    if (address !== `` && (await addPrinter(address, address))) {
        typed.value = ``;
    }
};
</script>

<template>
    <RowGroup :label="t(`desktop.os.printers.add`)" :aria-busy="lookingForPrinters">
        <template #actions>
            <span v-if="lookingForPrinters" class="flex items-center gap-1.5 text-2xs text-subtle" role="status">
                <Icon name="spinner" spin aria-hidden="true" />{{ t(`desktop.os.printers.looking`) }}
            </span>
            <button v-else type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` })" @click="lookForPrinters">
                {{ t(`desktop.os.printers.lookAgain`) }}
            </button>
        </template>
        <RowNote v-if="nearbyPrinters.length === 0">{{ t(`desktop.os.printers.help`) }}</RowNote>
        <Row
            v-for="printer in nearbyPrinters"
            :key="printer.address"
            icon="print"
            :title="printer.name"
            :description="aboutOf(printer)"
            one-line
            :data-find="printer.address"
        >
            <template v-if="printer.works !== `no`" #control>
                <Button
                    size="small"
                    tier="boring"
                    :label="t(`desktop.os.printers.addIt`)"
                    :aria-label="t(`desktop.os.printers.addOf`, { name: printer.name })"
                    :loading="addingPrinter === printer.address"
                    :disabled="addingPrinter !== undefined"
                    @click="addPrinter(printer.address, printer.name)"
                />
            </template>
        </Row>
        <RowNote variant="block">
            <form class="flex flex-col gap-1.5" @submit.prevent="addTyped">
                <label for="printer-address" class="text-2xs text-muted">{{ t(`desktop.os.printers.typed`) }}</label>
                <span class="flex items-center gap-2">
                    <input
                        id="printer-address"
                        v-model="typed"
                        type="text"
                        autocomplete="off"
                        spellcheck="false"
                        placeholder="192.168.1.40"
                        :disabled="addingPrinter !== undefined"
                        :class="ui.input({ size: `sm` }, `min-w-0 flex-1`)"
                    />
                    <Button
                        type="submit"
                        size="small"
                        tier="boring"
                        :label="t(`desktop.os.printers.addIt`)"
                        :loading="addingPrinter !== undefined && addingPrinter === typed.trim()"
                        :disabled="typed.trim() === `` || addingPrinter !== undefined"
                    />
                </span>
            </form>
        </RowNote>
    </RowGroup>
</template>
