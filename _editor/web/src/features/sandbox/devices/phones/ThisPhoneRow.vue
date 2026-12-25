<!-- The way in for the phone in the reader's hand, over the ways to add a computer (AddDeviceDialog.vue). -->
<script setup lang="ts">
import { Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { here, page } from "../../../../lib/routes/links";

const t = useT();
const { can } = useAccess();
const mayConnect = computed(() => can(`capabilities.add`) && can(`peers.pairPhone`));
</script>

<template>
    <RowGroup v-if="mayConnect">
        <RouterLink :to="here(page.phones(`connect`))" class="block">
            <Row interactive chevron icon="mobile" :title="t(`phoneRules.connect.title`)" />
        </RouterLink>
    </RowGroup>
</template>
