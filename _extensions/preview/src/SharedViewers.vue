<!-- Who opened an invite link, how often and when last: the one fact a password or an open link cannot tell. -->
<script setup lang="ts">
import { Icon, timeAgo } from "@intentic/extension-ui";
import type { ShareLink } from "./useShareLinks";
import { t } from "./i18n.js";

defineProps<{ viewers: ShareLink[`viewers`] }>();
</script>

<template>
    <ul class="flex flex-col gap-0.5 text-2xs text-subtle">
        <li v-for="viewer in viewers" :key="viewer.email" class="flex min-w-0 items-baseline gap-1.5">
            <Icon name="user" class="shrink-0" />
            <span class="truncate text-muted">{{ viewer.email }}</span>
            <span class="shrink-0">{{ t(`sharedLinks.viewerViews`, { n: viewer.views, when: timeAgo(viewer.lastAt, { days: true }) }, viewer.views) }}</span>
        </li>
    </ul>
</template>
