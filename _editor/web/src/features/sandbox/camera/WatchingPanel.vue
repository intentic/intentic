<!-- EVERYTHING THE SANDBOX SEES NOW, in the rail's sensing tile beside what it hears (shell/rail/tools/ListeningTile.vue):
     one row per running watching session with its camera, who started it, how long it has run, when it stops by itself and
     how many frames it kept, its kept frames for those who may see them (the owner and maintainers, as the daemon holds),
     and a Stop anyone who sees the sandbox may press; this window's own previews, whose Stop ends them here; and a camera a
     program here reads (`host-camera`, an agent's snapshot), with no Stop: it closes when that program is done. -->
<script setup lang="ts">
import { Button, Icon, Notice, Row, RowGroup } from "@intentic/ui";
import { noticeOf, useNow } from "@intentic/ui/async";
import { formatElapsed } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { RouterLink } from "vue-router";
import { useTier } from "../../../client/sandbox/useTier";
import { ownPreviews } from "../../../models/sandbox/camera/cameraPreview";
import { type Seeing, seeingName } from "../../../models/sandbox/camera/seeing";
import { watchingRoute } from "../../../models/sandbox/devices/deviceLinks";
import WatchingLine from "./WatchingLine.vue";
import { useWatchingStop } from "./watchingStop";

const { seeings, label } = defineProps<{ seeings: readonly Seeing[]; label?: string | undefined }>();
const emit = defineEmits<{ leave: [] }>();

const t = useT();
const { canShip } = useTier();
const { stopping, failure, stop } = useWatchingStop();
const now = useNow(true, 1_000);

const keyOf = (seeing: Seeing): string => (seeing.kind === `session` ? seeing.session.id : `${seeing.kind}:${seeing.ref}`);
const elapsed = (since: number): string => formatElapsed((now.value - since) / 1000);
const streamLine = (seeing: Extract<Seeing, { kind: `stream` }>): string => {
    const said = t(`sandbox.watching.raw`, { count: seeing.readers }, seeing.readers);
    return seeing.since === undefined ? said : `${said} · ${elapsed(Date.parse(seeing.since))}`;
};
// This window's preview of that camera: its Stop ends the one the device page holds.
const stopPreview = (ref: string): void => {
    for (const preview of ownPreviews.value.filter((held) => held.ref === ref)) {
        preview.stop();
    }
};
</script>

<template>
    <div class="flex flex-col gap-2">
        <Notice v-if="failure" :of="noticeOf(failure)" />
        <RowGroup :label="label">
            <Row v-for="seeing in seeings" :key="keyOf(seeing)" icon="camera">
                <template #title>{{ seeingName(seeing) }}</template>
                <template #description>
                    <WatchingLine v-if="seeing.kind === `session`" :session="seeing.session" />
                    <template v-else-if="seeing.kind === `preview`">{{ t(`sandbox.watching.yourPreview`) }} · {{ elapsed(seeing.since) }}</template>
                    <template v-else>{{ streamLine(seeing) }}</template>
                </template>
                <template v-if="seeing.kind !== `stream`" #control>
                    <div class="flex shrink-0 items-center gap-1">
                        <Button
                            v-if="seeing.kind === `session` && canShip"
                            :as="RouterLink"
                            :to="watchingRoute(seeing.session.id)"
                            size="small"
                            tier="quiet"
                            :label="t(`sandbox.watching.kept`)"
                            @click="emit(`leave`)"
                        />
                        <Button
                            v-if="seeing.kind === `session`"
                            size="small"
                            tier="quiet"
                            :label="t(`sandbox.listening.stop`)"
                            :loading="stopping.has(seeing.session.id)"
                            :disabled="stopping.has(seeing.session.id)"
                            @click="stop(seeing.session.id)"
                        >
                            <template #icon><Icon name="stop" /></template>
                        </Button>
                        <Button v-else size="small" tier="quiet" :label="t(`sandbox.listening.stop`)" @click="stopPreview(seeing.ref)">
                            <template #icon><Icon name="stop" /></template>
                        </Button>
                    </div>
                </template>
            </Row>
        </RowGroup>
    </div>
</template>
