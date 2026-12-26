<!-- WHO READS WHOSE CONVERSATIONS, on Access ▸ People beside who may come in (sandbox-contract schemas/seal.ts): everyone
     who can see a conversation's part of the workspace, or each author choosing, or private by default. One choice, saved
     as it is pressed, for Full access and the owner; anyone else reads it. An organisation that fixed it holds it, and the
     block says so. Its (i) says, honestly, what a private conversation is sealed from here, which depends on whose machine
     the sandbox runs on. -->
<script setup lang="ts">
import type { SealMode } from "@intentic/sandbox-contract/schemas/seal";
import { Row, RowGroup, RowNote, SegmentedControl } from "@intentic/ui";
import { messageOr } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useTier } from "../../../../client/sandbox/useTier";
import { useSealHouse } from "../../../../models/conversations/seal/useSealHouse";
import SealExplainer from "./SealExplainer.vue";

const t = useT();

const { house, setMode } = useSealHouse();
const { canShip } = useTier();

const MODES: readonly SealMode[] = [`everyone`, `chooses`, `private`];
const label = (mode: SealMode): string => t(`sandbox.sealHouse.mode.${mode}`);
// Only `everyone` takes something away, and its label does not say so: its card does.
const options = computed(() =>
    MODES.map((mode) => ({
        value: mode,
        label: label(mode),
        disabled: saving.value,
        ...(mode === `everyone` ? { title: { title: label(mode), note: t(`sandbox.sealHouse.hint.everyone`) } } : {}),
    })),
);
const changeable = computed(() => canShip.value && house.value?.locked !== true);
// Who changes it, said only to a reader who cannot. How many are private now is on the (i), beside what private means.
const note = computed((): string | undefined => {
    if (house.value?.locked === true) {
        return t(`sandbox.sealHouse.locked`);
    }
    return canShip.value ? undefined : t(`sandbox.sealHouse.whoChanges`);
});

const saving = ref(false);
const failure = ref<string>();
const choose = async (mode: SealMode): Promise<void> => {
    if (mode === house.value?.mode) {
        return;
    }
    saving.value = true;
    failure.value = undefined;
    try {
        await setMode(mode);
    } catch (error) {
        failure.value = messageOr(error, t(`sandbox.sealHouse.saveFailed`));
    } finally {
        saving.value = false;
    }
};
</script>

<template>
    <RowGroup v-if="house !== undefined" data-setting="access-conversations" :label="t(`sandbox.sealHouse.title`)">
        <!-- What private means here, drawn: sealed in the app and from every agent, and on a machine of your own, not from its shell. -->
        <template #info>
            <SealExplainer :hosted="house.hosted" :sealed="house.sealed" />
        </template>
        <Row :title="t(`sandbox.sealHouse.rule`)">
            <template #control>
                <SegmentedControl v-if="changeable" wrap :model-value="house.mode" :options="options" @update:model-value="choose" />
                <span v-else class="text-sm text-content" data-seal-mode>{{ label(house.mode) }}</span>
            </template>
        </Row>
        <RowNote v-if="failure !== undefined"
            ><span role="alert" class="text-danger">{{ failure }}</span></RowNote
        >
        <RowNote v-if="note !== undefined">{{ note }}</RowNote>
    </RowGroup>
</template>
