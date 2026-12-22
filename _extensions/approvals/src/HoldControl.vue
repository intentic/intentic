<!-- A held (approved, counting down) item's two ways out of the mis-click hold: Stop puts it back in review, Start now
skips the rest of the wait. Start now is not offered where the filer required a passkey: a new date is a new yes, and
that yes must be the passkey's; nor while the item waits behind another, which no date changes. -->
<script setup lang="ts">
import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { Button, Icon } from "@intentic/extension-ui";
import { passkeyCosignOf } from "./passkeyApprove";
import { t } from "./i18n.js";

const { item, label, waiting, disabled } = defineProps<{ item: ApprovalSummary; label: string; waiting: boolean; disabled: boolean }>();
const emit = defineEmits<{ stop: []; now: [] }>();
</script>

<template>
    <Button
        :label="t(`approvalsView.stop`)"
        size="small"
        tier="boring"
        :disabled="disabled"
        :aria-label="t(`approvalsView.stopPutBackIn`, { item: label })"
        v-tooltip.top="{ title: t(`approvalsView.backToReview`), note: t(`approvalsView.wontGoAhead`) }"
        @click="emit(`stop`)"
    >
        <template #icon><Icon name="undo" /></template>
    </Button>
    <Button
        v-if="passkeyCosignOf(item) !== `required` && !waiting"
        :label="t(`approvalsView.startNow`)"
        size="small"
        tier="boring"
        :disabled="disabled"
        :aria-label="t(`approvalsView.startItem`, { item: label })"
        @click="emit(`now`)"
    >
        <template #icon><Icon name="play" /></template>
    </Button>
</template>
