<!-- What an opened row holds: an item on its way or done, whole, as it was read when the reader said yes to it. -->
<script setup lang="ts">
import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import ActionBody from "../ActionBody.vue";
import PostBody from "../PostBody.vue";

const { item } = defineProps<{ item: ApprovalSummary }>();
</script>

<template>
    <PostBody v-if="item.kind === `post`" :post="item" />
    <ActionBody v-else :action="item" />
</template>
