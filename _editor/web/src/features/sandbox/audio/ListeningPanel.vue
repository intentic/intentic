<!-- EVERYTHING THE SANDBOX HEARS NOW, opened from the rail's listening tile (shell/rail/tools/ListeningTile.vue): one row
     per running session with its source, who started it, how long it has run, when it stops by itself and whether its
     sound is kept, and a Stop anyone who sees the sandbox may press; the transcript beside it for those who may read it
     (the owner and maintainers, as the daemon holds). A source a program here reads raw (`host-audio record`, a Pulse
     recorder) is listed too, with no Stop: it ends when that program does. -->
<script setup lang="ts">
import { Button, Icon, Notice, Row, RowGroup } from "@intentic/ui";
import { formatElapsed } from "@intentic/ui/format";
import { noticeOf, useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { RouterLink } from "vue-router";
import { useTier } from "../../../client/sandbox/useTier";
import { type Hearing, hearingName, kindOf, sourceIcon } from "../../../models/sandbox/audio/hearing";
import { transcriptRoute } from "../../../models/sandbox/devices/deviceLinks";
import SessionLine from "./SessionLine.vue";
import { useSessionStop } from "./sessionStop";

const { hearings, label } = defineProps<{ hearings: readonly Hearing[]; label?: string | undefined }>();
const emit = defineEmits<{ leave: [] }>();

const t = useT();
const { canShip } = useTier();
const { stopping, failure, stop } = useSessionStop();
const now = useNow(true, 1_000);

const rawLine = (hearing: Extract<Hearing, { kind: `stream` }>): string => {
    const said = t(`sandbox.listening.raw`, { count: hearing.readers }, hearing.readers);
    return hearing.since === undefined ? said : `${said} · ${formatElapsed((now.value - Date.parse(hearing.since)) / 1000)}`;
};
</script>

<template>
    <div class="flex flex-col gap-2">
        <Notice v-if="failure" :of="noticeOf(failure)" />
        <RowGroup :label="label">
            <Row v-for="hearing in hearings" :key="hearing.kind === `session` ? hearing.session.id : `raw:${hearing.ref}`" :icon="sourceIcon(kindOf(hearing.ref))">
                <template #title>{{ hearingName(hearing) }}</template>
                <template #description>
                    <SessionLine v-if="hearing.kind === `session`" :session="hearing.session" />
                    <template v-else>{{ rawLine(hearing) }}</template>
                </template>
                <template v-if="hearing.kind === `session`" #control>
                    <div class="flex shrink-0 items-center gap-1">
                        <Button
                            v-if="canShip"
                            :as="RouterLink"
                            :to="transcriptRoute(hearing.session.id)"
                            size="small"
                            tier="quiet"
                            :label="t(`sandbox.listening.transcript`)"
                            @click="emit(`leave`)"
                        />
                        <Button
                            size="small"
                            tier="quiet"
                            :label="t(`sandbox.listening.stop`)"
                            :loading="stopping.has(hearing.session.id)"
                            :disabled="stopping.has(hearing.session.id)"
                            @click="stop(hearing.session.id)"
                        >
                            <template #icon><Icon name="stop" /></template>
                        </Button>
                    </div>
                </template>
            </Row>
        </RowGroup>
    </div>
</template>
