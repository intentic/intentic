<!-- One section's row in a hub's index as a desktop reads it: the docked rail's, and the narrow pane's section switcher's. -->
<script setup lang="ts">
import { Row } from "@intentic/ui";
import type { RouteLocationRaw } from "vue-router";
import { badgeSpeaks } from "../views/viewBadge";
import type { HubTab } from "./hubNav";
import HubRowBadge from "./HubRowBadge.vue";

// One body for both, so a section reads the same whether the rail stands beside the page or opens from the switcher.
defineProps<{
    tab: HubTab;
    to: RouteLocationRaw;
    selected: boolean;
}>();
</script>

<template>
    <!-- Internal navigation wraps the presentational row to provide its href. -->
    <RouterLink :to="to" class="block">
        <Row as="div" density="dense" interactive :icon="tab.icon" :title="tab.label" :selected="selected" class="rounded-lg">
            <!-- A fact about the section, so it rides the row's #meta cluster. -->
            <!-- The test stays out here, unlike the corner badges, because `#meta` is a slot Row only draws when it is filled. -->
            <template v-if="tab.badge !== undefined && badgeSpeaks(tab.badge)" #meta>
                <HubRowBadge :badge="tab.badge" />
            </template>
        </Row>
    </RouterLink>
</template>
