<!-- An account's site, as its brand mark: dimmed while the account cannot act, a skeleton while nobody knows whose it is. -->
<script setup lang="ts">
import { basePx, BrandMark } from "@intentic/ui";
import type { AccountLine } from "./roleAccounts";

const { line, size, favicon, reading = false } = defineProps<{ line: AccountLine; size: number; favicon?: string | undefined; reading?: boolean }>();
</script>

<template>
    <span v-if="reading && line.account === undefined" class="skeleton block shrink-0 rounded-lg" :style="{ width: basePx(size), height: basePx(size) }" aria-hidden="true" />
    <BrandMark
        v-else
        :size="size"
        :name="line.account?.site ?? line.name"
        :logo="line.account?.logo"
        :favicon="favicon"
        :icon="line.account?.icon ?? `globe`"
        :idle="line.trouble !== undefined"
    />
</template>
