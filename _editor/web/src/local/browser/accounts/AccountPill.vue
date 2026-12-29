<!-- WHO THE PAGE IN FRONT IS SIGNED IN AS, at the head of the address bar, where somebody looks before they type a password. A
     press on it goes through to the field. -->
<script setup lang="ts">
import AccountMark from "../../../features/browsers/strip/AccountMark.vue";
import type { StripAccount } from "../../../features/browsers/stripTab";

defineProps<{ account: StripAccount }>();
</script>

<template>
    <span class="pointer-events-none -ml-2 flex h-6 min-w-0 shrink-0 items-center gap-1.5 rounded-full bg-overlay pl-1.5 pr-2.5 text-2xs text-content">
        <AccountMark :account="account" />
        <span class="max-w-32 truncate">{{ account.name }}</span>
    </span>
</template>
