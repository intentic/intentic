<!-- A COMPUTER'S WATCHING SESSIONS, under its cameras (DeviceCamera.vue): the ones running now, each with who started it,
     how long it has run, when it stops by itself and how many frames it kept, and its Stop for anyone who sees the
     sandbox; then the ones kept on record, newest first, each with why it stopped. Each opens what it kept (its frames and
     events, WatchingSession.vue) for those who may see them. The record keeps the last few in view; the rest are a press
     away. -->
<script setup lang="ts">
import type { WatchingSession } from "@intentic/sandbox-contract/schemas/camera";
import { Button, Icon, Row, RowGroup, RowNote, StatusBadge, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { useTier } from "../../../../client/sandbox/useTier";
import { watchingRunning } from "../../../../models/sandbox/camera/seeing";
import { watchingRoute } from "../../../../models/sandbox/devices/deviceLinks";
import WatchingLine from "../../camera/WatchingLine.vue";
import { useWatchingStop } from "../../camera/watchingStop";

const { sessions, machineKey } = defineProps<{ sessions: readonly WatchingSession[]; machineKey: string }>();

const t = useT();
const { canShip } = useTier();
const { mobile } = useDevice();
const { stopping, failure, stop } = useWatchingStop();

// The stopped ones kept in view before "Show all".
const KEPT_SHOWN = 3;
const all = ref(false);
const running = computed(() => sessions.filter((session) => watchingRunning(session)));
const stopped = computed(() => sessions.filter((session) => !watchingRunning(session)));
const shown = computed(() => [...running.value, ...(all.value ? stopped.value : stopped.value.slice(0, KEPT_SHOWN))]);
const hidden = computed(() => stopped.value.length - KEPT_SHOWN);
</script>

<template>
    <RowGroup :label="t(`sandbox.deviceCamera.sessionsTitle`)">
        <template v-if="hidden > 0" #actions>
            <Button
                size="small"
                tier="quiet"
                :label="all ? t(`sandbox.deviceCamera.showFewer`) : t(`sandbox.deviceCamera.showAll`, { count: stopped.length })"
                @click="all = !all"
            />
        </template>
        <RowNote v-if="failure" tone="danger">{{ failure }}</RowNote>
        <Row v-for="session in shown" :key="session.id" icon="camera" :controls="mobile && watchingRunning(session) ? `under` : undefined" :one-line="mobile">
            <template #title><span class="block" :class="mobile ? `truncate` : ``">{{ session.label }}</span></template>
            <template #description><WatchingLine :session="session" :keeps="!mobile" :brief="mobile" /></template>
            <template v-if="watchingRunning(session)" #meta>
                <StatusBadge variant="danger" icon="circle-fill" size="xs" :label="t(`sandbox.watching.live`)" class="shrink-0" />
            </template>
            <template #control>
                <div class="flex shrink-0 items-center gap-1">
                    <Button
                        v-if="canShip"
                        :as="RouterLink"
                        :to="watchingRoute(session.id, machineKey)"
                        size="small"
                        tier="quiet"
                        :label="t(`sandbox.watching.kept`)"
                    />
                    <Button
                        v-if="watchingRunning(session)"
                        size="small"
                        tier="quiet"
                        :label="t(`sandbox.listening.stop`)"
                        :loading="stopping.has(session.id)"
                        :disabled="stopping.has(session.id)"
                        @click="stop(session.id)"
                    >
                        <template #icon><Icon name="stop" /></template>
                    </Button>
                </div>
            </template>
        </Row>
    </RowGroup>
</template>
