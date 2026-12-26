<!-- The workspace route: resizable panes on a desktop, a drill-down viewer on a phone. -->
<script lang="ts">
import { useDevice } from "@intentic/ui";
import { asyncView, warmView } from "../../../components/asyncView";

// Made once, as this module is read, and not by each mount: in the setup below they registered with the idle walk only
// once the workspace had been opened, so the larger half of it was fetched on the first press, and made anew on every
// later one, waited for again though its code was here.
const WorkspaceDesktop = asyncView(() => import("./WorkspaceDesktop.vue"));
const WorkspaceMobile = asyncView(() => import("./WorkspaceMobile.vue"));
// Whoever fetched this is about to draw one of the two, so that one is asked for without waiting to be mounted.
warmView(useDevice().mobile.value ? WorkspaceMobile : WorkspaceDesktop);
</script>

<script setup lang="ts">
const { mobile } = useDevice();
</script>

<template>
    <WorkspaceMobile v-if="mobile" />
    <WorkspaceDesktop v-else />
</template>
