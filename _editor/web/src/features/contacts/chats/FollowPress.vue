<!-- The conversation bar's way to the chats that follow its contact: how many do, always in sight while any does, and the list of them under a press. -->
<script setup lang="ts">
import type { S2sThreadSummary } from "@intentic/sandbox-contract/schemas/s2s";
import { Icon, ResponsiveOverlay, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef } from "vue";
import { useContactFollows } from "../../../models/contacts/chats/follows";
import type { ChatPartner } from "../../../models/contacts/conversations";
import FollowingChats from "./FollowingChats.vue";

const { partner, threads, size } = defineProps<{ partner: ChatPartner; threads: readonly S2sThreadSummary[]; size: `md` | `xl` }>();

const t = useT();
const { follows } = useContactFollows(() => partner.id);
const open = ref(false);
const press = useTemplateRef<HTMLButtonElement>(`press`);
const count = computed(() => follows.value.length);
const label = computed(() => (count.value === 0 ? t(`sandbox.contacts.follows.title`) : t(`sandbox.contacts.follows.count`, { count: count.value }, count.value)));
</script>

<template>
    <button
        ref="press"
        type="button"
        :class="ui.iconButton({ size, on: open, wide: count > 0 })"
        :aria-label="label"
        :aria-expanded="open"
        v-tooltip.bottom="label"
        :data-follows="count"
        @click="open = !open"
    >
        <Icon name="comments" />
        <span v-if="count > 0" class="text-xs tabular-nums">{{ count }}</span>
    </button>
    <ResponsiveOverlay v-model="open" :anchor="press ?? undefined" :header="t(`sandbox.contacts.follows.title`)" side="bottom" cross="end" panel-class="w-80" padded titled>
        <FollowingChats :partner="partner" :threads="threads" />
    </ResponsiveOverlay>
</template>
