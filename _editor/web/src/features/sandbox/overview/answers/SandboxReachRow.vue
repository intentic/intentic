<!-- WHAT IT CAN REACH, the third of the Overview's three answers: how many connections the sandbox holds (accounts,
     computers, servers, tools) and how many of them need a look, as one line that opens the Connections page, which is
     where each is added, signed in or removed. Nothing is changed here: a connection is a thing with its own steps, not
     a value. Maintainer and up, as the list is (the daemon holds every sign-in); hidden for anyone else. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { useTier } from "../../../../client/sandbox/useTier";
import { here, page } from "../../../../lib/routes/links";
import { connectionState, isConnection } from "../../../../models/capabilities/connections";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";
import OverviewSettingRow from "../OverviewSettingRow.vue";
import { EDITABLE_VALUE } from "../overviewLook";

const t = useT();
const { canShip } = useTier();
const { capabilities, loaded } = useCapabilities();

// What the Connections page lists: an extension installed from git and an older sandbox's link card are no connection.
const connections = computed(() => capabilities.value.filter((each) => isConnection(each.kind)));
// Unfinished or broken, in the Connections page's own judgement (connections.ts ranks them above what merely works).
const needLook = computed(() => connections.value.filter((each) => connectionState(each.kind, each).rank <= 1).length);
const summary = computed(() => {
    const count = connections.value.length;
    return count === 0 ? t(`sandbox.sandboxOverview.reachNone`) : t(`sandbox.sandboxOverview.reachCount`, { count }, count);
});
const toConnections = computed(() => here(page.capabilities()));
</script>

<template>
    <OverviewSettingRow v-if="canShip && loaded.state === `ready`" data-setting="overview-reach" :label="t(`sandbox.sandboxOverview.reach`)">
        <RouterLink :to="toConnections" :class="EDITABLE_VALUE" data-overview-reach>
            <span class="flex min-w-0 items-baseline gap-1.5">
                <span class="min-w-0 break-words">{{ summary }}</span>
                <Icon name="chevron-right" class="shrink-0 text-2xs text-subtle opacity-60 transition-opacity group-hover/value:opacity-100" aria-hidden="true" />
            </span>
        </RouterLink>
        <p v-if="needLook > 0" class="text-2xs text-warning" data-overview-reach-attention>
            {{ t(`sandbox.sandboxOverview.reachAttention`, { count: needLook }, needLook) }}
        </p>
    </OverviewSettingRow>
</template>
