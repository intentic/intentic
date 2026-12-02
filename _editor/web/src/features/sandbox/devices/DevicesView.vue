<script setup lang="ts">
import { Page } from "@intentic/ui";
import { computed } from "vue";
import { useRoute } from "vue-router";
import SandboxDevices from "./SandboxDevices.vue";
import DeviceScreenPage from "./remote/DeviceScreenPage.vue";
import ListeningTranscript from "./sound/ListeningTranscript.vue";
import WatchingSession from "./camera/WatchingSession.vue";
import { selectedKey } from "../../../models/sandbox/devices/deviceLinks";

// The Devices view: what is on the other end of this sandbox, as a page of its own on the rail, the way Devices is
// one in a local window. Until 2026-10-01 it was a section of the Sandbox hub, which kept it a click and a list away and
// left the work running on a machine with nowhere outside the hub to show. The board and each machine's page are
// SandboxDevices; this only gives them the page every rail view stands in.

// The board is a grid of tiles and takes the wide page, so a fleet lays out three across where a window has the room;
// one machine's page is a column of rows and keeps the reading width.
const route = useRoute();
const width = computed(() => (selectedKey(route.query[`device`]) === undefined ? `wide` : `content`));
// A machine's screen takes the whole view, edge to edge, rather than a column of the page (remote/DeviceScreenPage.vue).
const screen = computed(() => selectedKey(route.query[`screen`]) !== undefined);
// A listening session's transcript is read in the machine page's column, with its way back there (sound/).
const transcript = computed(() => selectedKey(route.query[`transcript`]));
// So is what a watching session kept (camera/).
const watching = computed(() => selectedKey(route.query[`watching`]));
</script>

<template>
    <DeviceScreenPage v-if="screen" />
    <Page v-else :width="transcript === undefined && watching === undefined ? width : `content`">
        <ListeningTranscript v-if="transcript !== undefined" :session="transcript" :machine-key="selectedKey(route.query[`device`])" />
        <WatchingSession v-else-if="watching !== undefined" :session="watching" :machine-key="selectedKey(route.query[`device`])" />
        <SandboxDevices v-else />
    </Page>
</template>
