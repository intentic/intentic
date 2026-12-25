<!-- WHAT IT CAN REACH, the third of the Overview's three answers: how many connections the sandbox holds (accounts,
     computers, servers, tools) and how many of them need a look, as one line that opens the Connections page, which is
     where each is added, signed in or removed. Nothing is changed here: a connection is a thing with its own steps, not
     a value. Maintainer and up, as the list is (the daemon holds every sign-in); hidden for anyone else. -->
<script setup lang="ts">
import { StatusBadge } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useTier } from "../../../../client/sandbox/useTier";
import { here, page } from "../../../../lib/routes/links";
import { connectionState, isConnection } from "../../../../models/capabilities/connections";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";
import ReachHint from "../hints/ReachHint.vue";
import OverviewSettingRow from "../row/OverviewSettingRow.vue";
import OverviewValue from "../row/OverviewValue.vue";

const t = useT();
const { canShip } = useTier();
const { capabilities, loaded } = useCapabilities();

// What the Connections page lists: an extension installed from git and an older sandbox's link card are no connection.
const connections = computed(() => capabilities.value.filter((each) => isConnection(each.kind)));
// Unfinished or broken, in the Connections page's own judgement (connections.ts ranks them above what merely works).
const needLook = computed(() => connections.value.filter((each) => connectionState(each.kind, each).rank <= 1).length);
// The row's name says what is counted, so the answer is the number alone.
const answer = computed(() => (connections.value.length === 0 ? t(`sandbox.sandboxOverview.reachNone`) : String(connections.value.length)));
const toConnections = computed(() => here(page.capabilities()));
</script>

<template>
    <OverviewSettingRow v-if="canShip && loaded.state === `ready`" data-setting="overview-reach" icon="plug" :label="t(`sandbox.sandboxOverview.reach`)">
        <template #hint><ReachHint :connections="connections" /></template>
        <OverviewValue :text="answer" :to="toConnections" mark="chevron-right" data-overview-reach>
            <template v-if="needLook > 0" #aside>
                <StatusBadge size="xs" loud variant="warning" :label="t(`sandbox.sandboxOverview.reachAttention`, { count: needLook }, needLook)" data-overview-reach-attention />
            </template>
        </OverviewValue>
    </OverviewSettingRow>
</template>
