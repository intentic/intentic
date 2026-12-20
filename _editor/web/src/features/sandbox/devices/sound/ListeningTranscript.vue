<!-- A LISTENING SESSION'S TRANSCRIPT, AS IT GROWS (`?transcript=<session>` on the Devices view): the source and who started
     the session, its Stop while it runs or why it stopped, then what was said, one final segment per line with the time
     the computer heard it and the speaker where speakers are labelled, and the guess at speech still going on greyed at
     the end until its final replaces it (transcriptFollow.ts). Reading it is the owner's and maintainers' only: it is what
     was said in the owner's room or on their call, so anyone else is told so rather than asked for it. -->
<script setup lang="ts">
import type { ListeningSession, TranscriptSegment } from "@intentic/sandbox-contract/schemas/audio";
import { Button, Icon, Row, RowGroup, RowNote, StatusBadge, ui } from "@intentic/ui";
import { formatClock, timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { useTier } from "../../../../client/sandbox/useTier";
import { hearingName, kindOf, running, sourceIcon } from "../../../../models/sandbox/audio/hearing";
import { useTranscript } from "../../../../models/sandbox/audio/transcriptFollow";
import { boardRoute, deviceRoute } from "../../../../models/sandbox/devices/deviceLinks";
import { parseAudioSourceRef } from "@intentic/sandbox-contract/schemas/audio";
import SessionLine from "../../audio/SessionLine.vue";
import { useSessionStop } from "../../audio/sessionStop";

const { session: id, machineKey } = defineProps<{ session: string; machineKey: string | undefined }>();

const t = useT();
const { canShip } = useTier();
const view = useTranscript(computed(() => (canShip.value ? id : undefined)));
const session = computed(() => view.value.session);
const back = computed(() => (machineKey === undefined ? boardRoute() : deviceRoute(machineKey)));
const name = computed(() => {
    const now = session.value;
    return now === undefined ? undefined : hearingName({ device: parseAudioSourceRef(now.source)?.device ?? now.source, label: now.label });
});

const STOPPED = {
    asked: `sandbox.listeningTranscript.stoppedAsked`,
    "time-limit": `sandbox.listeningTranscript.stoppedTime`,
    revoked: `sandbox.listeningTranscript.stoppedRevoked`,
    lost: `sandbox.listeningTranscript.stoppedLost`,
    error: `sandbox.listeningTranscript.stoppedError`,
} as const satisfies Record<NonNullable<ListeningSession[`stopReason`]>, string>;
const stoppedLine = (stopped: ListeningSession): string => {
    const why = t(STOPPED[stopped.stopReason ?? `asked`]);
    return stopped.stoppedAt === undefined ? why : `${why} · ${timeAgo(Date.parse(stopped.stoppedAt))}`;
};

const when = (segment: TranscriptSegment): string => formatClock(Date.parse(segment.start));
const { stopping, failure, stop } = useSessionStop();
</script>

<template>
    <div class="flex flex-col gap-6">
        <div class="flex flex-col gap-3">
            <RouterLink :to="back" :class="ui.textButton({ size: `xs` }, `inline-flex w-fit items-center`)">
                <Icon name="chevron-right" class="rotate-180 text-2xs" aria-hidden="true" />
                {{ machineKey === undefined ? t(`ui.devicePage.allDevices`) : t(`sandbox.listeningTranscript.back`) }}
            </RouterLink>
            <Row v-if="session" :flush="true" :heading="2" :icon="sourceIcon(kindOf(session.source))">
                <template #title>{{ name }}</template>
                <template #description>
                    <SessionLine v-if="running(session)" :session="session" />
                    <template v-else>{{ stoppedLine(session) }}</template>
                </template>
                <template #meta>
                    <StatusBadge
                        :variant="running(session) ? `danger` : `neutral`"
                        icon="circle-fill"
                        size="xs"
                        :label="running(session) ? t(`sandbox.deviceSound.live`) : t(`sandbox.listeningTranscript.stopped`)"
                        class="shrink-0"
                    />
                </template>
                <template v-if="running(session)" #control>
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

        <RowGroup :label="t(`sandbox.listeningTranscript.title`)">
            <RowNote v-if="!canShip">{{ t(`sandbox.listeningTranscript.notYours`) }}</RowNote>
            <RowNote v-else-if="view.missing" variant="empty">{{ t(`sandbox.listeningTranscript.missing`) }}</RowNote>
            <template v-else>
                <RowNote v-if="failure" tone="danger">{{ failure }}</RowNote>
                <RowNote v-if="view.error" tone="warning">{{ view.error }}</RowNote>
                <RowNote v-if="session && view.segments.length === 0 && !view.partial" variant="empty">
                    {{ running(session) ? t(`sandbox.listeningTranscript.empty`) : t(`sandbox.listeningTranscript.emptyStopped`) }}
                </RowNote>
                <RowNote v-else-if="!session && !view.error">{{ t(`sandbox.deviceSound.checking`) }}</RowNote>
                <RowNote v-if="view.segments.length > 0 || view.partial" variant="block">
                    <ol class="flex flex-col gap-2" aria-live="polite">
                        <li v-for="segment in view.segments" :key="segment.id" class="flex gap-3 text-sm">
                            <span class="w-12 shrink-0 pt-px text-2xs tabular-nums text-subtle">{{ when(segment) }}</span>
                            <span class="min-w-0 text-content">
                                <span v-if="segment.speaker" class="mr-1.5 text-2xs font-semibold text-muted">{{ segment.speaker }}</span>{{ segment.text }}
                            </span>
                        </li>
                        <li v-if="view.partial" class="flex gap-3 text-sm">
                            <span class="w-12 shrink-0 pt-px text-2xs tabular-nums text-subtle">{{ when(view.partial) }}</span>
                            <span class="min-w-0 italic text-subtle">
                                <span v-if="view.partial.speaker" class="mr-1.5 text-2xs font-semibold">{{ view.partial.speaker }}</span>{{ view.partial.text }}
                            </span>
                        </li>
                    </ol>
                </RowNote>
            </template>
        </RowGroup>
    </div>
</template>
