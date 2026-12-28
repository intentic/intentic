<!-- ONE SIDE OF A COMPUTER IN ITS PICTURE: Windows, a distro on it, or the only side a Mac or a server has. A line of the
     systems' box: its mark and name, whether it answers (a dot, and a word only when it does not), a mark when it warns,
     and at the end the shell open on it now and the agent it runs. A distro on a Windows PC stands under the Windows side,
     in from it. Pressing the side opens it in the inspector, where its agent, its errands and its screen and terminals
     are. -->
<script setup lang="ts">
import { BrandMark, Icon, type StatusVariant, toneDot, toneInk } from "@intentic/ui";
import { timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { osMark } from "../../../../models/sandbox/devices/deviceFacts";
import { type DeviceRow, deviceState, deviceTone } from "../../../../models/sandbox/devices/deviceRows";
import { useRemoteStatus } from "../../../../models/sandbox/devices/remote/remoteApi";
import { remoteSide, statusWanted } from "../../../../models/sandbox/devices/remote/remoteOffers";
import { environmentTitle } from "../machineEnvironments";
import { MAP_HEADING, MAP_ROW } from "./panel";

const t = useT();

const {
    side,
    readAt,
    version,
    errand,
    heads = false,
    open = false,
    working = false,
} = defineProps<{
    side: DeviceRow;
    readAt: number;
    /** The agent it runs, where the page has one to name. */
    version?: string | undefined;
    /** The worst thing it warns of. Upkeep is the strip's over the picture: a blue (i) on a system read as help about it. */
    errand?: `warning` | `danger` | undefined;
    /** It is a system of the computer's own rather than a distro standing under one. */
    heads?: boolean;
    open?: boolean;
    /** Its agent is being updated or restarted: a turning mark where its dot is, wherever the inspector is. */
    working?: boolean;
}>();

const emit = defineEmits<{ press: [] }>();

const mark = computed(() => osMark(side.device));
const tone = computed<StatusVariant>(() => deviceTone(side.device, readAt));

// The shells open on it now, from any browser: the first by name, the rest counted; the inspector lists them all.
const query = useRemoteStatus(() => (statusWanted(side) ? side.device.hostId : undefined));
const terminals = computed(() => {
    const status = query.data.value;
    return status === undefined ? [] : (remoteSide(side, { kind: `answered`, status })?.terminals ?? []);
});
</script>

<template>
    <button
        type="button"
        :class="[MAP_ROW, { 'ui-row-select-on': open }]"
        :aria-label="environmentTitle(side)"
        :aria-pressed="open"
        @click="emit(`press`)"
    >
        <BrandMark :size="18" :name="environmentTitle(side)" :icon="mark.icon" :tint="mark.tint" :plain="true" :idle="tone === `neutral`" />
        <span class="flex min-w-0 flex-1 items-center gap-2.5 text-2xs">
            <span class="min-w-0 truncate" :class="[heads ? MAP_HEADING : `text-xs`, tone === `neutral` ? `text-muted` : `text-content`]" data-select-title>{{ environmentTitle(side) }}</span>
            <span class="inline-flex shrink-0 items-center gap-1.5" :class="tone === `neutral` ? `text-subtle` : toneInk(`warning`)">
                <Icon v-if="working" name="spinner" spin class="text-2xs text-info" aria-hidden="true" />
                <span v-else :class="toneDot(tone, `size-1.5 rounded-full`)" aria-hidden="true" />
                <template v-if="tone !== `success`">{{ deviceState(side.device, readAt) }}</template>
            </span>
            <Icon v-if="errand" name="exclamation-circle" class="shrink-0 text-xs" :class="toneInk(errand)" :aria-label="t(`sandbox.machineMap.wantsAHand`)" />
        </span>
        <span v-if="terminals[0]" class="inline-flex min-w-0 items-center gap-1.5 text-2xs text-subtle">
            <Icon name="terminal" class="shrink-0 text-2xs" aria-hidden="true" />
            <span class="truncate font-mono text-muted">{{ terminals[0].title }}</span>
            <span class="shrink-0">{{ timeAgo(terminals[0].createdAt) }}</span>
            <span v-if="terminals.length > 1" class="shrink-0">+{{ terminals.length - 1 }}</span>
        </span>
        <span v-if="version" class="shrink-0 text-2xs text-subtle">{{ t(`sandbox.machineMap.agent`, { version }) }}</span>
    </button>
</template>
