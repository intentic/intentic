<script setup lang="ts">
import { RowGroup, RowNote } from "@intentic/ui";
import { useTier } from "../../../client/sandbox/useTier";
import ArrivalPanel from "./ArrivalPanel.vue";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { accessWords } from "../../../client/sandbox/access/accessWords";

// Card chrome and the role check for the inbound direction. The panel's rows and notes are this group's own, laid
// straight on its card: wrapped in a RowNote block they became a group in a group, hairlines inset and padding doubled.

const t = useT();

const { canShip: canOperate } = useTier();
// Who it is for, in the words every refusal uses: moving a sandbox is a maintainer's, as the daemon holds it.
const maintainersOnly = computed(() => accessWords({ kind: `tier`, floor: `maintainer` }).short);
</script>

<template>
    <RowGroup data-setting="environment-import" :label="t(`sandbox.importCard.import`)">
        <ArrivalPanel v-if="canOperate" />
        <RowNote v-else icon="lock">{{ maintainersOnly }}</RowNote>
    </RowGroup>
</template>
