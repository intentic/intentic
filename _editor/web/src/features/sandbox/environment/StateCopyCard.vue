<!-- WHETHER A COPY OF THIS SANDBOX'S CONVERSATIONS AND SETTINGS IS KEPT ON THE COMPUTERS THAT SYNC ITS FILES (settings
     `stateCopy`, off until somebody turns it on; the contract's sync/state-copy.ts says what it is and who does what). Off,
     the row says where a copy would go; on, each computer has a row that says when it last made one, and the first row says
     that the next is waiting for the disk. Called a copy and never a backup: a backup here is the work sent to a git remote,
     or the whole sandbox kept on a drive (Devices). Nothing here announces itself: a wait is a line on this page alone. -->
<script setup lang="ts">
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { Button, Notice, Row, RowGroup, RowNote, timeAgo, ToggleSwitch, toneInk, useNow } from "@intentic/ui";
import { formatClock } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { accessWords } from "../../../client/sandbox/access/accessWords";
import { useTier } from "../../../client/sandbox/useTier";
import HintLanes from "../../../components/hint/HintLanes.vue";
import { syncRoute } from "../../../models/sandbox/devices/deviceLinks";
import { useSyncStatus } from "../../../models/sandbox/devices/useSyncStatus";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";

const t = useT();
const { canShip } = useTier();
const maintainersOnly = computed(() => accessWords({ kind: `tier`, floor: `maintainer` }).short);
const { settings, patch, refusal } = useSandboxSettings();
const { status } = useSyncStatus();

const on = computed(() => settings.value?.stateCopy === true);
// A daemon older than the choice serves its settings without it, and has nothing to switch.
const offered = computed(() => settings.value === undefined || settings.value.stateCopy !== undefined);

// Every folder that holds /work, which is what a copy can go into: a project's own folder never gets one.
const places = computed(() =>
    (status.value?.machines ?? []).flatMap(({ hostname, pairings }) =>
        pairings.flatMap(({ mode, localDir, remoteDir, paused, stateCopy }) =>
            mode === `sync` && localDir !== undefined && (remoteDir ?? WORKSPACE_ROOT) === WORKSPACE_ROOT
                ? [{ host: hostname, folder: `${localDir}${localDir.includes(`\\`) ? `\\` : `/`}${STATE_DIR}`, paused: paused === true, copy: stateCopy }]
                : [],
        ),
    ),
);
type Place = (typeof places.value)[number];
const nowhere = computed(() => status.value !== undefined && places.value.length === 0);
// An agent from before the choice goes on copying by itself, so its computer is named whatever the switch says.
const rows = computed(() => places.value.filter((place) => on.value || place.copy === undefined));
// Off, where a copy would go once it is turned on; a computer with a row of its own is not named twice.
const wouldGo = computed(() => (on.value ? [] : places.value.filter((place) => place.copy !== undefined)));

const now = useNow(() => on.value, 60_000);
const lastCopy = ({ copy }: Place): string | undefined => {
    if (copy === undefined || !on.value) {
        return undefined;
    }
    if (copy.copying === true) {
        return t(`sandbox.stateCopyCard.copying`);
    }
    return copy.at === undefined ? t(`sandbox.stateCopyCard.notYet`) : t(`sandbox.stateCopyCard.copied`, { when: timeAgo(copy.at, { now: now.value }) });
};
// What stands between a computer and its next copy, or what became of the last one.
const snag = ({ copy, paused }: Place): string | undefined => {
    if (copy === undefined) {
        return t(`sandbox.stateCopyCard.olderAgent`);
    }
    if (paused) {
        return t(`sandbox.stateCopyCard.paused`);
    }
    return copy.failure === undefined || copy.copying === true ? undefined : t(`sandbox.stateCopyCard.failed`, { why: copy.failure });
};
const waiting = computed(() => (on.value ? status.value?.stateCopy?.waitingSince : undefined));
</script>

<template>
    <RowGroup v-if="offered" data-setting="environment-state-copy" :label="t(`sandbox.stateCopyCard.group`)">
        <RowNote v-if="!canShip" icon="lock">{{ maintainersOnly }}</RowNote>
        <template v-else>
            <!-- Nowhere to copy to: no switch, unless one was left on, which can still be turned off. -->
            <Row v-if="!nowhere || on" icon="comments" :title="t(`sandbox.stateCopyCard.what`)">
                <template #hint>
                    <HintLanes
                        :title="t(`sandbox.stateCopyCard.hint.title`)"
                        :lanes="[
                            {
                                name: t(`sandbox.stateCopyCard.hint.copied`),
                                apart: true,
                                steps: [
                                    { icon: `comments`, text: t(`sandbox.stateCopyCard.hint.conversations`) },
                                    { icon: `paperclip`, text: t(`sandbox.stateCopyCard.hint.attachments`) },
                                    { icon: `history`, text: t(`sandbox.stateCopyCard.hint.records`) },
                                    { icon: `cog`, text: t(`sandbox.stateCopyCard.hint.settings`) },
                                ],
                            },
                            {
                                name: t(`sandbox.stateCopyCard.hint.never`),
                                apart: true,
                                steps: [
                                    { icon: `key`, text: t(`sandbox.stateCopyCard.hint.secrets`), tone: `faded` },
                                    { icon: `image`, text: t(`sandbox.stateCopyCard.hint.pictures`), tone: `faded` },
                                ],
                            },
                            {
                                name: t(`sandbox.stateCopyCard.hint.when`),
                                steps: [
                                    { icon: `clock`, text: t(`sandbox.stateCopyCard.hint.tenMinutes`) },
                                    { icon: `database`, text: t(`sandbox.stateCopyCard.hint.quiet`) },
                                    { icon: `desktop`, text: t(`sandbox.stateCopyCard.hint.made`), tone: `good` },
                                ],
                            },
                            {
                                name: t(`sandbox.stateCopyCard.hint.turnedOff`),
                                steps: [{ icon: `desktop`, text: t(`sandbox.stateCopyCard.hint.stays`) }],
                            },
                        ]"
                    />
                </template>
                <template v-if="waiting !== undefined || wouldGo.length > 0" #description>
                    <template v-if="waiting !== undefined">{{ t(`sandbox.stateCopyCard.waiting`, { since: formatClock(waiting) }) }}</template>
                    <span v-else class="flex flex-col">
                        <span v-for="place in wouldGo" :key="place.host + place.folder">
                            {{ t(`sandbox.stateCopyCard.to`, { host: place.host }) }} · <span class="font-mono text-2xs break-all">{{ place.folder }}</span>
                        </span>
                    </span>
                </template>
                <template #control>
                    <ToggleSwitch
                        :model-value="on"
                        :disabled="settings === undefined"
                        :aria-label="t(`sandbox.stateCopyCard.switch`)"
                        @update:model-value="(value: boolean) => patch({ stateCopy: value })"
                    />
                </template>
            </Row>
            <Row v-for="place in rows" :key="place.host + place.folder" icon="desktop" :title="place.host" indent>
                <template #description>
                    <span class="font-mono text-2xs break-all">{{ place.folder }}</span>
                </template>
                <template v-if="lastCopy(place) !== undefined" #meta>{{ lastCopy(place) }}</template>
                <template v-if="snag(place) !== undefined" #below>
                    <p class="m-0 text-xs" :class="place.copy?.failure !== undefined && !place.paused ? toneInk(`warning`) : `text-muted`">{{ snag(place) }}</p>
                </template>
            </Row>
            <Row v-if="nowhere" icon="desktop" :title="t(`sandbox.stateCopyCard.nowhere`)">
                <template #control>
                    <RouterLink :to="syncRoute()"><Button size="small" tier="boring" :label="t(`sandbox.syncCopyRow.setUp`)" /></RouterLink>
                </template>
            </Row>
            <!-- A copy that follows deletions is no safety net, which somebody relying on it has to be able to see. -->
            <RowNote v-if="on && !nowhere" icon="trash">{{ t(`sandbox.stateCopyCard.deletions`) }}</RowNote>
            <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
        </template>
    </RowGroup>
</template>
