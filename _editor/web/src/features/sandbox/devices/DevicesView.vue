<script setup lang="ts">
import { Page, providePageBack, useDevice, useScrollPlaces } from "@intentic/ui";
import { type ComponentPublicInstance, computed, defineComponent, ref } from "vue";
import { useRoute } from "vue-router";
import Capabilities from "../../capabilities/Capabilities.vue";
import SandboxDevices from "./SandboxDevices.vue";
import DeviceScreenPage from "./remote/DeviceScreenPage.vue";
import ListeningTranscript from "./sound/ListeningTranscript.vue";
import WatchingSession from "./camera/WatchingSession.vue";
import { PART_QUERY } from "./map/machineMap";
import { selectedKey } from "../../../models/sandbox/devices/deviceLinks";

// The Devices address: the Connections page with its Devices filter open (2026-12-19). A computer is one kind of
// connection, so its board is a filter of that page, beside the accounts and services, rather than a rail view of its
// own as it was from 2026-10-01; it keeps its address, so every link to a machine, a screen or a session still lands.
// The board and each machine's page are SandboxDevices; this hands them to the page as its Devices body.
//
// On a phone it is a page of its own: Connections is another row of the same menu there, and its frame put that page's
// slice menu and its Simple | Advanced switch, which changes nothing here, over every computer. The board, a computer and
// each part of one are screens inside one another, each headed by its own name (DeviceBoard, DevicePage, SessionHead).
const route = useRoute();
// A machine's screen takes the whole view, edge to edge, rather than a column of the page (remote/DeviceScreenPage.vue).
const screen = computed(() => selectedKey(route.query[`screen`]) !== undefined);
// A listening session's transcript is read in the machine page's column, with its way back there (sound/).
const transcript = computed(() => selectedKey(route.query[`transcript`]));
// So is what a watching session kept (camera/).
const watching = computed(() => selectedKey(route.query[`watching`]));
const { mobile } = useDevice();
const page = ref<ComponentPublicInstance>();
useScrollPlaces(
    computed(() => (page.value?.$el instanceof HTMLElement ? page.value.$el : undefined)),
    () => [`device`, PART_QUERY, `transcript`, `watching`].map((key) => selectedKey(route.query[key]) ?? ``).join(` `),
    // The board and a computer are come back to; a part of one is read from its top.
    (left) =>
        left
            .split(` `)
            .slice(1)
            .every((part) => part === ``),
);

// A pane too narrow for the page's rail has the way back in the page's own header; the board's, inside it, holds none.
const UnderPage = defineComponent({
    setup: (_, { slots }) => {
        providePageBack(computed(() => undefined));
        return () => slots[`default`]?.();
    },
});
</script>

<template>
    <DeviceScreenPage v-if="screen" />
    <Page v-else-if="mobile" ref="page" width="wide">
        <ListeningTranscript v-if="transcript !== undefined" :session="transcript" :machine-key="selectedKey(route.query[`device`])" />
        <WatchingSession v-else-if="watching !== undefined" :session="watching" :machine-key="selectedKey(route.query[`device`])" />
        <SandboxDevices v-else />
    </Page>
    <Capabilities v-else>
        <template #devices>
            <UnderPage>
                <ListeningTranscript v-if="transcript !== undefined" :session="transcript" :machine-key="selectedKey(route.query[`device`])" />
                <WatchingSession v-else-if="watching !== undefined" :session="watching" :machine-key="selectedKey(route.query[`device`])" />
                <SandboxDevices v-else />
            </UnderPage>
        </template>
    </Capabilities>
</template>
