<script setup lang="ts">
import { Modal, useDevice } from "@intentic/ui";
import ThisPhoneRow from "./phones/ThisPhoneRow.vue";
import DesktopSyncCard from "./sync/DesktopSyncCard.vue";
import { useT } from "@intentic/ui/i18n";

// Pairing a machine is a task, not a state to read, so it lives in a box you open and close rather than in
// a permanently-expanded card at the foot of the board. On a phone the device in the reader's hand comes before the one
// across the room, whose command has to be carried to it.

const t = useT();
const { mobile } = useDevice();

const open = defineModel<boolean>("open", { required: true });
</script>

<template>
    <Modal v-model:open="open" size="lg" :header="t(`sandbox.words.addDevice`)">
        <div class="flex flex-col gap-6">
            <ThisPhoneRow v-if="mobile" />
            <DesktopSyncCard />
        </div>
    </Modal>
</template>
