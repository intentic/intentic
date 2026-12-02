<!-- WHAT A WATCHING SESSION KEPT, AS IT GROWS (`?watching=<session>` on the Devices view): the camera and who started the
     session, its Stop while it runs or why it stopped, then the frames it kept, newest first, one shown large (the newest
     until another is picked) with when the computer captured it and why it was kept (on its schedule, or how much of the
     picture changed), and under them what else happened: when it started, the gaps nothing could be seen in, notes, and
     how it stopped (watchEvents.ts). Seeing it is the owner's and maintainers' only: it is what a camera saw in the
     owner's room, so anyone else is told so rather than asked for it. -->
<script setup lang="ts">
import type { WatchEvent } from "@intentic/sandbox-contract/schemas/camera";
import { Button, Icon, Row, RowGroup, RowNote, StatusBadge, ui } from "@intentic/ui";
import { formatPercent, formatTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { SHARED_SCOPE } from "../../../../app/workspaceScope";
import { useTier } from "../../../../client/sandbox/useTier";
import { cameraDevice, framesFolder, seeingName, stoppedWords, watchingRunning } from "../../../../models/sandbox/camera/seeing";
import { useWatchEvents } from "../../../../models/sandbox/camera/watchEvents";
import { useWatching } from "../../../../models/sandbox/camera/watchingWatch";
import { boardRoute, deviceRoute } from "../../../../models/sandbox/devices/deviceLinks";
import { downloadOriginal, picture } from "../../../../models/workspace/home/thumbnails";
import WatchingLine from "../../camera/WatchingLine.vue";
import { useWatchingStop } from "../../camera/watchingStop";

const { session: id, machineKey } = defineProps<{ session: string; machineKey: string | undefined }>();

const t = useT();
const { canShip } = useTier();
const frame = useWatching();
// What the watch says of it now: a frame kept or a state changed is the cue to read its events again.
const moved = (): string => {
    const now = frame.value?.sessions.find((session) => session.id === id);
    return now === undefined ? `` : `${now.state}/${String(now.frames)}/${String(now.changes)}`;
};
const view = useWatchEvents(
    computed(() => (canShip.value ? id : undefined)),
    moved,
);
// The watch's copy is the fresher of the two while it runs; the events read's once it is gone from the watch.
const session = computed(() => frame.value?.sessions.find((each) => each.id === id) ?? view.value.session);
const running = computed(() => session.value !== undefined && watchingRunning(session.value));
const back = computed(() => (machineKey === undefined ? boardRoute() : deviceRoute(machineKey)));
const name = computed(() => (session.value === undefined ? undefined : seeingName({ device: cameraDevice(session.value.camera), label: session.value.label })));

type KeptFrame = Extract<WatchEvent, { type: `frame` }>;
const kept = computed(() => view.value.events.filter((event): event is KeptFrame => event.type === `frame`).toReversed());
const others = computed(() => view.value.events.filter((event) => event.type !== `frame`));
const folder = computed(() => (session.value === undefined ? undefined : framesFolder(session.value)));
const pathOf = (frameEvent: KeptFrame): string => `${folder.value ?? ``}/${frameEvent.file}`;

// The frames in view: the newest first, more a press away.
const PAGE = 24;
const shownCount = ref(PAGE);
const shown = computed(() => kept.value.slice(0, shownCount.value));
const picked = ref<string>();
const large = computed(() => kept.value.find((each) => each.file === picked.value) ?? kept.value[0]);
const largeUrl = computed(() => (large.value === undefined ? undefined : picture(SHARED_SCOPE, pathOf(large.value), `view`)?.url));
const tileUrl = (frameEvent: KeptFrame): string | undefined => picture(SHARED_SCOPE, pathOf(frameEvent), `tile`)?.url;

const why = (frameEvent: KeptFrame): string =>
    frameEvent.why === `change`
        ? t(`sandbox.watchingSession.changed`, { share: formatPercent((frameEvent.change ?? 0) * 100) })
        : t(`sandbox.watchingSession.scheduled`);
const at = (iso: string): string => formatTime(Date.parse(iso));
const eventWords = (event: WatchEvent): string => {
    switch (event.type) {
        case `started`:
            return t(`sandbox.watchingSession.started`, { size: `${String(event.width)}×${String(event.height)}` });
        case `gap`:
            return t(event.reason === `paused` ? `sandbox.watchingSession.gapPaused` : `sandbox.watchingSession.gapLost`, { until: at(event.end) });
        case `note`:
            return event.text;
        case `stopped`:
            return session.value === undefined ? t(`sandbox.watching.stoppedAsked`) : stoppedWords(session.value)[0] ?? ``;
        case `frame`:
            return why(event);
    }
};
const eventAt = (event: WatchEvent): string => at(event.type === `gap` ? event.start : event.at);
const { stopping, failure, stop } = useWatchingStop();
</script>

<template>
    <div class="flex flex-col gap-6">
        <div class="flex flex-col gap-3">
            <RouterLink :to="back" :class="ui.textButton({ size: `xs` }, `inline-flex w-fit items-center`)">
                <Icon name="chevron-right" class="rotate-180 text-2xs" aria-hidden="true" />
                {{ machineKey === undefined ? t(`ui.devicePage.allDevices`) : t(`sandbox.listeningTranscript.back`) }}
            </RouterLink>
            <Row v-if="session" :flush="true" :heading="2" icon="camera">
                <template #title>{{ name }}</template>
                <template #description><WatchingLine :session="session" :keeps="true" /></template>
                <template #meta>
                    <StatusBadge
                        :variant="running ? `danger` : `neutral`"
                        size="xs"
                        :dot="true"
                        :label="running ? t(`sandbox.watching.live`) : t(`sandbox.listeningTranscript.stopped`)"
                        class="shrink-0"
                    />
                </template>
                <template v-if="running" #control>
                    <Button
                        size="small"
                        tier="boring"
                        :label="t(`sandbox.listening.stop`)"
                        :loading="stopping.has(session.id)"
                        :disabled="stopping.has(session.id)"
                        @click="stop(session.id)"
                    >
                        <template #icon><Icon name="stop" /></template>
                    </Button>
                </template>
            </Row>
        </div>

        <RowGroup :label="t(`sandbox.watchingSession.frames`)">
            <RowNote v-if="!canShip">{{ t(`sandbox.watchingSession.notYours`) }}</RowNote>
            <RowNote v-else-if="view.missing" variant="empty">{{ t(`sandbox.listeningTranscript.missing`) }}</RowNote>
            <template v-else>
                <RowNote v-if="failure" tone="danger">{{ failure }}</RowNote>
                <RowNote v-if="view.error" tone="warning">{{ view.error }}</RowNote>
                <RowNote v-if="!session && !view.error">{{ t(`sandbox.deviceSound.checking`) }}</RowNote>
                <RowNote v-else-if="session && kept.length === 0" variant="empty">
                    {{ running ? t(`sandbox.watchingSession.empty`) : t(`sandbox.watchingSession.emptyStopped`) }}
                </RowNote>
                <RowNote v-if="large" variant="block">
                    <figure class="flex flex-col gap-2">
                        <div class="relative aspect-video w-full overflow-hidden rounded-md bg-overlay">
                            <img v-if="largeUrl" :src="largeUrl" :alt="`${name ?? ``} ${at(large.at)}`" class="absolute inset-0 h-full w-full object-contain" />
                            <Icon v-else name="spinner" spin class="absolute inset-0 m-auto text-subtle" />
                        </div>
                        <figcaption class="flex items-center gap-2 text-xs">
                            <span class="tabular-nums text-content">{{ at(large.at) }}</span>
                            <span class="min-w-0 flex-1 truncate text-subtle">{{ why(large) }}</span>
                            <Button size="small" tier="quiet" :label="t(`sandbox.deviceCamera.download`)" @click="downloadOriginal(SHARED_SCOPE, pathOf(large))">
                                <template #icon><Icon name="download" /></template>
                            </Button>
                        </figcaption>
                        <ol class="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2">
                            <li v-for="each in shown" :key="each.file">
                                <button
                                    type="button"
                                    class="flex w-full flex-col gap-1 rounded-md p-1 text-left transition-colors hover:bg-overlay"
                                    :class="each.file === large.file ? `bg-overlay ring-1 ring-primary-500` : ``"
                                    :aria-pressed="each.file === large.file"
                                    @click="picked = each.file"
                                >
                                    <span class="relative block aspect-video w-full overflow-hidden rounded-sm bg-overlay">
                                        <img v-if="tileUrl(each)" :src="tileUrl(each)" alt="" class="absolute inset-0 h-full w-full object-cover" />
                                    </span>
                                    <span class="flex items-center gap-1 text-2xs">
                                        <span class="tabular-nums text-muted">{{ at(each.at) }}</span>
                                        <span v-if="each.why === `change`" class="truncate text-subtle">{{ formatPercent((each.change ?? 0) * 100) }}</span>
                                    </span>
                                </button>
                            </li>
                        </ol>
                        <Button
                            v-if="kept.length > shownCount"
                            size="small"
                            tier="quiet"
                            class="self-start"
                            :label="t(`sandbox.watchingSession.more`, { count: kept.length - shownCount })"
                            @click="shownCount += PAGE"
                        />
                    </figure>
                </RowNote>
            </template>
        </RowGroup>

        <RowGroup v-if="canShip && others.length > 0" :label="t(`sandbox.watchingSession.events`)">
            <RowNote variant="block">
                <ol class="flex flex-col gap-2">
                    <li v-for="(event, index) in others" :key="`${event.type}:${index}`" class="flex gap-3 text-sm">
                        <span class="w-16 shrink-0 pt-px text-2xs tabular-nums text-subtle">{{ eventAt(event) }}</span>
                        <span class="min-w-0 text-content">{{ eventWords(event) }}</span>
                    </li>
                </ol>
            </RowNote>
        </RowGroup>
    </div>
</template>
