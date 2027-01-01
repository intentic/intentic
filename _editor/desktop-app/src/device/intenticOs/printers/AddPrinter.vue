<script setup lang="ts">
import type { IntenticOsNearbyPrinter } from "@intentic/sandbox-contract/schemas/intentic-os-printers";
import { Button, Row, RowGroup, RowNote, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { OsLogin } from "../../../osSettings";
import { hostOf } from "./printerCard";
import { addingPrinter, addPrinter, askToSignIn, lookForPrinters, lookingForPrinters, nearbyPrinters, signingIn, stopLookingForPrinters, stopSigningIn } from "./printers";
import SignInForm from "./SignInForm.vue";

// ADD A PRINTER: what is on the network and plugged in, looked for as long as this is open, and an address for one that no
// look finds (another network, a printer that does not say it is there). One that wants to know who prints asks for a name
// and a password before it is added.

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

const add = ({ address, name, signIn }: IntenticOsNearbyPrinter): void => {
    if (signIn) {
        askToSignIn(address);
        return;
    }
    void addPrinter(address, name);
};

const typed = ref(``);
const address = computed(() => typed.value.trim());
const addTyped = async (login?: OsLogin): Promise<void> => {
    if (address.value !== `` && (await addPrinter(address.value, address.value, login))) {
        typed.value = ``;
    }
};
/** Not one of the finds', whose form is under it. */
const typedAsks = computed(() => address.value !== `` && signingIn.value?.to === address.value);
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
            indent
            :data-find="printer.address"
        >
            <template v-if="printer.works !== `no` && signingIn?.to !== printer.address" #control>
                <Button
                    size="small"
                    tier="boring"
                    :label="t(`desktop.os.printers.addIt`)"
                    :aria-label="t(`desktop.os.printers.addOf`, { name: printer.name })"
                    :loading="addingPrinter === printer.address"
                    :disabled="addingPrinter !== undefined"
                    @click="add(printer)"
                />
            </template>
            <template v-if="signingIn?.to === printer.address" #below>
                <SignInForm
                    :name="printer.name"
                    :wrong="signingIn.wrong"
                    :busy="addingPrinter === printer.address"
                    @login="(login) => addPrinter(printer.address, printer.name, login)"
                    @cancel="stopSigningIn"
                />
            </template>
        </Row>
        <RowNote variant="block">
            <form class="flex flex-col gap-1.5" @submit.prevent="addTyped()">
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
                        :loading="addingPrinter !== undefined && addingPrinter === address && !typedAsks"
                        :disabled="address === `` || addingPrinter !== undefined"
                    />
                </span>
            </form>
            <SignInForm
                v-if="typedAsks"
                class="pt-3"
                :name="address"
                :wrong="signingIn?.wrong"
                :busy="addingPrinter === address"
                @login="addTyped"
                @cancel="stopSigningIn"
            />
        </RowNote>
    </RowGroup>
</template>
