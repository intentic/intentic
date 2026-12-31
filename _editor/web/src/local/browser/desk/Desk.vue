<!-- INTENTIC OS'S DESKTOP: the picture, the person's assistant in the middle of it, and one row of what they open at its foot
     (useDesk.ts). Their sandboxes, the sites they go to and this PC's settings stood here too until 2026-12-31, eleven icons and
     more with nothing among them to write in; they are behind the row's last tile.
     The picture and the row are this page's own, so they are there with no network, and before the assistant is. Its page draws
     its own part of the same picture. -->
<script setup lang="ts">
import { computed } from "vue";
import type { LocalBrowserRoster } from "../../../app/environments/localHost";
import DeskRoom from "./DeskRoom.vue";
import DeskRow from "./DeskRow.vue";
import { useDeskHere } from "./useDesk";

const { roster } = defineProps<{ roster: LocalBrowserRoster | undefined }>();

const desk = useDeskHere();
// While anything hangs over the desktop the assistant is under this page, and seen through what is left free for it.
// While it is on the picture, this strip of it is the one at rest, as the assistant's page draws its own part (sunset.css).
const isLaid = computed(() => desk?.room.value?.laid === true);
</script>

<template>
    <div class="desk absolute inset-0 flex flex-col overflow-hidden" data-desk :data-room="isLaid ? `` : undefined">
        <div class="os-desktop absolute inset-x-0 bottom-0" :class="isLaid ? `h-(--desk-row)` : `top-0`" aria-hidden="true"></div>
        <DeskRoom class="picture-words relative" :roster="roster" />
        <DeskRow class="picture-words relative h-(--desk-row) shrink-0 px-4 pt-3" :roster="roster" @leave="desk?.does(`keys`)" />
    </div>
</template>

<style scoped>
.desk {
    --desk-row: 8.5rem;
}
</style>
