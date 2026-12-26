<!-- A LISTENING SESSION'S TRANSCRIPT, AS IT GROWS (`?transcript=<session>` on the Devices view): the source and who started
     the session, its Stop while it runs or why it stopped, then what was said, one final segment per line with the time
     the computer heard it and the speaker where speakers are labelled, and the guess at speech still going on greyed at
     the end until its final replaces it (transcriptFollow.ts). Reading it is the owner's and maintainers' only: it is what
     was said in the owner's room or on their call, so anyone else is told so rather than asked for it. -->
<script setup lang="ts">
import type { ListeningSession, TranscriptSegment } from "@intentic/sandbox-contract/schemas/audio";
import { RowGroup, RowNote } from "@intentic/ui";
import { formatClock, timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useTier } from "../../../../client/sandbox/useTier";
import { hearingName, kindOf, running, sourceIcon } from "../../../../models/sandbox/audio/hearing";
import { useTranscript } from "../../../../models/sandbox/audio/transcriptFollow";
import { parseAudioSourceRef } from "@intentic/sandbox-contract/schemas/audio";
import SessionLine from "../../audio/SessionLine.vue";
import { useSessionStop } from "../../audio/sessionStop";
import SessionHead from "../SessionHead.vue";

const { session: id, machineKey } = defineProps<{ session: string; machineKey: string | undefined }>();

const t = useT();
const { canShip } = useTier();
const view = useTranscript(computed(() => (canShip.value ? id : undefined)));
const session = computed(() => view.value.session);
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
        <SessionHead
            :machine-key="machineKey"
            part="sound"
            :name="name"
            :icon="session === undefined ? `microphone` : sourceIcon(kindOf(session.source))"
            :running="session !== undefined && running(session)"
            :live-label="t(`sandbox.deviceSound.live`)"
            :stopping="stopping.has(id)"
            @stop="stop(id)"
        >
            <template v-if="session">
                <SessionLine v-if="running(session)" :session="session" />
                <template v-else>{{ stoppedLine(session) }}</template>
            </template>
        </SessionHead>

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
