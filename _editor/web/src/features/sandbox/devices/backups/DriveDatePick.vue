<script setup lang="ts">
import type { BackupGeneration } from "@intentic/sandbox-contract/schemas/device-backups";
import { Button, Picker, toneInk } from "@intentic/ui";
import { messageOr } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, shallowRef } from "vue";
import { generationSize, generationTitle } from "../../../../models/sandbox/devices/backups/backupGenerations";

// WHICH OF A DRIVE'S BACKUPS OF ONE SANDBOX comes back (2026-12-31). The folder's list says the newest of each; the others are
// asked for only by a reader who wants one, since listing them opens the sandbox's repository there.

const t = useT();

const { read } = defineProps<{ read: () => Promise<readonly BackupGeneration[]> }>();
/** The snapshot picked; undefined for the newest. */
const snapshot = defineModel<string | undefined>({ required: true });

const listed = shallowRef<readonly BackupGeneration[] | undefined>(undefined);
const reading = ref(false);
const failure = ref<string | undefined>(undefined);
const options = computed(() =>
    (listed.value ?? []).map((generation) => ({ value: generation.id, label: generationTitle(generation, Date.now()), description: generationSize(generation) ?? `` })),
);

const list = async (): Promise<void> => {
    reading.value = true;
    failure.value = undefined;
    try {
        listed.value = await read();
        snapshot.value = listed.value[0]?.id;
    } catch (error) {
        failure.value = messageOr(error, t(`sandbox.deviceBackups.restore.datesFailed`));
    } finally {
        reading.value = false;
    }
};
</script>

<template>
    <Picker v-if="listed" v-model="snapshot" variant="ghost" :options="options" :aria-label="t(`sandbox.deviceBackups.restore.date`)" :header="t(`sandbox.deviceBackups.restore.date`)" />
    <span v-else class="flex flex-wrap items-center justify-end gap-2">
        <span v-if="failure" :class="toneInk(`danger`, `text-xs`)" role="alert">{{ failure }}</span>
        <Button size="small" tier="quiet" :label="t(`sandbox.deviceBackups.restore.otherDate`)" :loading="reading" @click.prevent="list" />
    </span>
</template>
