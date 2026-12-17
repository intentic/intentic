<!-- ONE SIDE OF A COMPUTER ON ITS PICTURE: Windows, or a distro on it, or the only side a Mac or a server has. A region of
     the computer rather than a row: its mark and name, whether it answers (a dot, and a word only when it does not), the
     agent it runs, a mark when it wants a hand, and the shells open on it now. A distro on a Windows PC is drawn INSIDE
     the Windows side, as it is (the slot), and one this sandbox holds no door into is a dim region with its way to
     connect. Pressing the side opens it in the inspector, where its agent, its errands and its screen and terminals are. -->
<script setup lang="ts">
import { BrandMark, Icon, toneInk, type StatusVariant } from "@intentic/ui";
import { timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { osMark } from "../../../../models/sandbox/devices/deviceFacts";
import { type DeviceRow, deviceState, deviceTone } from "../../../../models/sandbox/devices/deviceRows";
import { useRemoteStatus } from "../../../../models/sandbox/devices/remote/remoteApi";
import { remoteSide, statusWanted } from "../../../../models/sandbox/devices/remote/remoteOffers";
import { environmentTitle } from "../machineEnvironments";

const t = useT();

const {
    side,
    readAt,
    version,
    errand,
    open = false,
    working = false,
} = defineProps<{
    side: DeviceRow;
    readAt: number;
    /** The agent it runs, where the page has one to name. */
    version?: string | undefined;
    /** The worst errand it raises, which tints its mark. */
    errand?: `warning` | `danger` | `info` | undefined;
    open?: boolean;
    /** Its agent is being updated or restarted: a turning mark where its dot is, wherever the inspector is. */
    working?: boolean;
}>();

const emit = defineEmits<{ press: [] }>();

const mark = computed(() => osMark(side.device));
const tone = computed<StatusVariant>(() => deviceTone(side.device, readAt));
const DOT = {
    success: `bg-success`,
    warning: `bg-warning`,
    danger: `bg-danger`,
    info: `bg-info`,
    neutral: `bg-subtle`,
    primary: `bg-primary`,
} as const satisfies Record<StatusVariant, string>;

// The shells open on it now, from any browser: what this side is doing for a person, said where the side is.
const query = useRemoteStatus(() => (statusWanted(side) ? side.device.hostId : undefined));
const terminals = computed(() => {
    const status = query.data.value;
    return status === undefined ? [] : (remoteSide(side, { kind: `answered`, status })?.terminals ?? []);
});
</script>

<template>
    <div class="flex min-w-0 flex-col gap-2 rounded-xl bg-content/[0.04] p-2">
        <!-- The open side is inked on its own press, not its region, so a distro side drawn inside it stays unmarked. -->
        <button
            type="button"
            class="flex min-w-0 flex-col gap-1.5 rounded-lg px-1 py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
            :class="{ 'ui-row-select-on': open }"
            :aria-label="environmentTitle(side)"
            :aria-pressed="open"
            @click="emit(`press`)"
        >
            <span class="flex min-w-0 items-center gap-2">
                <BrandMark :size="16" :name="environmentTitle(side)" :icon="mark.icon" :tint="mark.tint" :plain="true" :idle="tone === `neutral`" />
                <span class="min-w-0 truncate text-xs font-medium text-content" data-select-title>{{ environmentTitle(side) }}</span>
                <Icon v-if="working" name="spinner" spin class="shrink-0 text-2xs text-info" aria-hidden="true" />
                <span v-else class="size-1.5 shrink-0 rounded-full" :class="DOT[tone]" aria-hidden="true" />
                <span v-if="tone !== `success`" class="shrink-0 text-2xs" :class="tone === `neutral` ? `text-subtle` : toneInk(`warning`)">{{
                    deviceState(side.device, readAt)
                }}</span>
                <span class="flex-1" />
                <Icon
                    v-if="errand"
                    :name="errand === `info` ? `info-circle` : `exclamation-circle`"
                    class="shrink-0 text-xs"
                    :class="toneInk(errand)"
                    :aria-label="t(`sandbox.machineMap.wantsAHand`)"
                />
                <span v-if="version" class="shrink-0 font-mono text-2xs text-subtle">{{ version }}</span>
            </span>
            <span v-if="terminals.length > 0" class="flex min-w-0 flex-wrap gap-1">
                <span
                    v-for="terminal in terminals"
                    :key="terminal.session"
                    class="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md bg-card px-1.5 py-0.5 text-2xs shadow-sm"
                >
                    <Icon name="terminal" class="shrink-0 text-2xs text-muted" aria-hidden="true" />
                    <span class="truncate font-mono text-content">{{ terminal.title }}</span>
                    <span class="shrink-0 text-subtle">{{ timeAgo(terminal.createdAt) }}</span>
                </span>
            </span>
        </button>
        <slot />
    </div>
</template>
