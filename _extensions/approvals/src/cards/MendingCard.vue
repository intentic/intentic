<!-- An item that failed and has an agent on the cause: it asks nothing of the reader until that agent is through. -->
<script setup lang="ts">
import type { ApprovalFix, ApprovalMaker, ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { toldOf } from "../failure/failure";
import FailureDetails from "../failure/FailureDetails.vue";
import FixChip from "../failure/FixChip.vue";
import ItemFacts from "../ItemFacts.vue";
import RejectButton from "../RejectButton.vue";
import CardLayout from "./CardLayout.vue";

const { item } = defineProps<{ item: ApprovalSummary; fix: ApprovalFix; place: string | undefined; maker?: ApprovalMaker | undefined; canShip: boolean }>();
const emit = defineEmits<{ reject: [] }>();
</script>

<template>
    <CardLayout>
        <template #facts><ItemFacts :item="item" :place="place" :maker="maker" /></template>
        <p class="text-sm text-content wrap-anywhere">{{ toldOf(item).words }}</p>
        <FailureDetails :item="item" />
        <template #when><FixChip :fix="fix" /></template>
        <template v-if="canShip" #actions><RejectButton :item="item" @reject="emit(`reject`)" /></template>
    </CardLayout>
</template>
