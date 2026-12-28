<!-- A COMPUTER'S FILES, as a part of its page (2026-12-28): the browser over them (features/computer-files/ComputerFiles.vue),
     with where it stands kept in the address, so a folder is a link and Back goes up out of one. -->
<script setup lang="ts">
import { PageHeader, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { fileSidesOf } from "../../../../models/computer-files/fileComputers";
import { type FilesPlace, filesPlaceOf, filesRoute } from "../../../../models/sandbox/devices/deviceLinks";
import type { MachineRow } from "../../../../models/sandbox/devices/deviceRows";
import ComputerFiles from "../../../computer-files/ComputerFiles.vue";

const { machine } = defineProps<{ machine: MachineRow }>();

const t = useT();
const route = useRoute();
const router = useRouter();
const { mobile } = useDevice();

const computer = computed(() => ({ key: machine.key, label: machine.label, sides: fileSidesOf(machine.environments.map((side) => side.device)) }));
const at = computed({
    get: () => filesPlaceOf(route.query),
    set: (next: FilesPlace) => {
        const to = filesRoute(machine.key, next);
        // A folder is a step Back takes back; a file is looked at over the one it is in.
        void (next.file === undefined && next.folder !== at.value.folder ? router.push(to) : router.replace(to));
    },
});
</script>

<template>
    <!-- On a desktop the way back above it names the computer. -->
    <PageHeader :title="t(`sandbox.computerFiles.title`)" :description="mobile ? machine.label : undefined" class="!mb-0" />
    <ComputerFiles v-model:at="at" :computer="computer" />
</template>
