<!-- THE HEAD OF ONE LISTENING OR WATCHING SESSION'S OWN SCREEN (ListeningTranscript.vue, WatchingSession.vue): the way back
     to the part of the computer it was started from, what is heard or seen, whether it still runs, and its Stop while it
     does. The line under the name is the caller's. -->
<script setup lang="ts">
import { Button, Icon, PageHeader, Row, StatusBadge, ui, useDevice } from "@intentic/ui";
import type { IconName } from "@intentic/ui/icons";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { boardRoute, doorRoute } from "../../../models/sandbox/devices/deviceLinks";

const { machineKey, part, icon, running, liveLabel, stopping } = defineProps<{
    machineKey: string | undefined;
    /** The part of the computer's page that starts and lists such sessions. */
    part: `sound` | `camera`;
    /** Undefined until the session is read: only the way back is drawn. */
    name: string | undefined;
    icon: IconName;
    running: boolean;
    liveLabel: string;
    stopping: boolean;
}>();
const emit = defineEmits<{ stop: [] }>();

const t = useT();
// A phone's screen is headed by the session's name, with the way back beside it.
const { mobile } = useDevice();
const back = computed(() => (machineKey === undefined ? boardRoute() : doorRoute(machineKey, part)));
</script>

<template>
    <div class="flex flex-col gap-3">
        <PageHeader v-if="mobile" :title="name ?? ``" />
        <RouterLink v-else :to="back" :class="ui.textButton({ size: `xs` }, `inline-flex w-fit items-center`)">
            <Icon name="chevron-right" class="rotate-180 text-2xs" aria-hidden="true" />
            {{ machineKey === undefined ? t(`ui.devicePage.allDevices`) : t(`sandbox.listeningTranscript.back`) }}
        </RouterLink>
        <Row v-if="name !== undefined" :flush="true" :heading="2" :icon="icon">
            <template v-if="!mobile" #title>{{ name }}</template>
            <template #description><slot /></template>
            <template #meta>
                <StatusBadge
                    :variant="running ? `danger` : `neutral`"
                    icon="circle-fill"
                    size="xs"
                    :label="running ? liveLabel : t(`sandbox.listeningTranscript.stopped`)"
                    class="shrink-0"
                />
            </template>
            <template v-if="running" #control>
                <Button size="small" tier="boring" :label="t(`sandbox.listening.stop`)" :loading="stopping" :disabled="stopping" @click="emit(`stop`)">
                    <template #icon><Icon name="stop" /></template>
                </Button>
            </template>
        </Row>
    </div>
</template>
