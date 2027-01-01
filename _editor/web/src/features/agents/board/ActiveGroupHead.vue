<script setup lang="ts">
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { countdownTo } from "../../../models/agent-status/agentStatus-clock";
import { sandboxNow } from "../../../models/agent-status/sandboxClock";
import { ANY_MOMENT } from "../../../models/fleet/board/activePhase";
import type { LaneGroup } from "./view/laneGroups";

// The head of a lane's group (LaneGroupBlock): up next, drafts (activePhase.ts), the findings that can wait
// (inboxSources.canWait), Finished's routines (laneGroups.isRoutine) or what was done on a yes, as the words in the press that folds it (<Fold>):
// its name; folded, how many it holds, and Up next also says when the first of them goes: what the rows in sight would have
// answered. Working has none (laneGroups.ts): it is always first, right under the lane's own header.

const props = defineProps<{
    group: LaneGroup;
    // It stands inside its group's panel, as the first of its rows, rather than on the board over its cards.
    panel: boolean;
}>();

const t = useT();

const label = computed(() => {
    switch (props.group.key) {
        case `next`:
            return t(`agents.activeGroups.next`);
        case `draft`:
            return t(`agents.activeGroups.drafts`);
        case `wait`:
            return t(`inbox.move.wait`);
        case `routines`:
            return t(`agents.activeGroups.routines`);
        case `settled`:
            return t(`agents.activeGroups.settled`);
        default:
            return ``;
    }
});

// Ticks only while it counts to a time, at the minute grain that time is written in: "due now" for a memory hold
// (ANY_MOMENT) never changes.
const tick = useNow(() => props.group.folded && props.group.goesAt > ANY_MOMENT && Number.isFinite(props.group.goesAt), 30_000);
const when = computed(() => {
    if (!props.group.folded || !Number.isFinite(props.group.goesAt)) {
        return undefined;
    }
    const clock = countdownTo(props.group.goesAt, sandboxNow(tick.value), true);
    if (clock === undefined) {
        return t(`agents.activeGroups.firstDue`);
    }
    return clock.wait ? t(`agents.activeGroups.firstIn`, { when: clock.text }) : t(`agents.activeGroups.firstAt`, { when: clock.text });
});
</script>

<template>
    <span class="font-semibold" :class="panel ? `shrink-0` : `min-w-0 truncate`">{{ label }}</span>
    <!-- Only what the cards in sight do not say themselves. -->
    <span v-if="group.folded" class="shrink-0 tabular-nums text-subtle">{{ group.cards.length + group.beside }}</span>
    <span v-if="when !== undefined" class="min-w-0 truncate text-subtle">· {{ when }}</span>
</template>
