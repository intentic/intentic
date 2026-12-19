<script setup lang="ts">
import { providePageBack } from "@intentic/ui";
import { computed, defineComponent } from "vue";
import { useRoute } from "vue-router";
import Capabilities from "../../capabilities/Capabilities.vue";
import SandboxDevices from "./SandboxDevices.vue";
import DeviceScreenPage from "./remote/DeviceScreenPage.vue";
import ListeningTranscript from "./sound/ListeningTranscript.vue";
import WatchingSession from "./camera/WatchingSession.vue";
import { selectedKey } from "../../../models/sandbox/devices/deviceLinks";

// The Devices address: the Connections page with its Devices filter open (2026-12-19). A computer is one kind of
// connection, so its board is a filter of that page, beside the accounts and services, rather than a rail view of its
// own as it was from 2026-10-01; it keeps its address, so every link to a machine, a screen or a session still lands.
// The board and each machine's page are SandboxDevices; this hands them to the page as its Devices body.
const route = useRoute();
// A machine's screen takes the whole view, edge to edge, rather than a column of the page (remote/DeviceScreenPage.vue).
const screen = computed(() => selectedKey(route.query[`screen`]) !== undefined);
// A listening session's transcript is read in the machine page's column, with its way back there (sound/).
const transcript = computed(() => selectedKey(route.query[`transcript`]));
// So is what a watching session kept (camera/).
const watching = computed(() => selectedKey(route.query[`watching`]));
// The page's own header holds the way back on a phone; the board's header under it, inside the page, holds none.
const UnderPage = defineComponent({
    setup: (_, { slots }) => {
        providePageBack(computed(() => undefined));
        return () => slots[`default`]?.();
    },
});
</script>

<template>
    <DeviceScreenPage v-if="screen" />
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
