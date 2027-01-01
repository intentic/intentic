<!-- An approved item's way back before it goes: Hold back puts it back to be approved again, Start now skips the rest of the
countdown. Start now is not offered where the filer required a passkey: a new date is a new yes, and that yes must be the
passkey's; nor to one that waits behind another, which no date changes, or that has a date of its own to change. -->
<script setup lang="ts">
import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { Button } from "@intentic/extension-ui";
import type { Movement } from "./board/queue";
import { passkeyCosignOf } from "./passkeyApprove";
import { t } from "./i18n.js";

const { item, label, movement, disabled } = defineProps<{ item: ApprovalSummary; label: string; movement: Movement; disabled: boolean }>();
const emit = defineEmits<{ stop: []; now: [] }>();
</script>

<template>
    <Button
        :label="t(`approvalsView.holdBack`)"
        size="small"
        thumb
        :tier="movement === `soon` ? `boring` : `quiet`"
        :disabled="disabled"
        :aria-label="t(`approvalsView.holdBackItem`, { item: label })"
        v-tooltip.top="{ title: t(`approvalsView.holdBack`), note: t(`approvalsView.holdBackNote`) }"
        @click="emit(`stop`)"
    />
    <Button
        v-if="movement === `soon` && passkeyCosignOf(item) !== `required`"
        :label="t(`approvalsView.startNow`)"
        size="small"
        thumb
        tier="boring"
        :disabled="disabled"
        :aria-label="t(`approvalsView.startItem`, { item: label })"
        @click="emit(`now`)"
    />
</template>
