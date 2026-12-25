<!-- A waiting item's Reject, which only opens the question (RejectDialog.vue): the trash mark in a row of controls, and on a
phone, where it stands beside Approve under the post, its word. -->
<script setup lang="ts">
import { Button, Icon, ui, useDevice } from "@intentic/extension-ui";
import { t } from "../i18n.js";

const { item } = defineProps<{ /** The item by name, for a screen reader. */ item: string }>();
const emit = defineEmits<{ reject: [] }>();

const { mobile } = useDevice();
</script>

<template>
    <Button
        v-if="mobile"
        :label="t(`approvalsView.reject2`)"
        :aria-label="t(`approvalsView.reject`, { item })"
        size="small"
        thumb
        tier="quiet"
        tone="danger"
        @click="emit(`reject`)"
    />
    <button
        v-else
        type="button"
        :class="ui.iconButton({ size: `lg`, tone: `danger` })"
        :aria-label="t(`approvalsView.reject`, { item })"
        v-tooltip.top="{ title: t(`approvalsView.reject2`), note: t(`approvalsView.deletesFile`) }"
        @click="emit(`reject`)"
    >
        <Icon name="trash" />
    </button>
</template>
