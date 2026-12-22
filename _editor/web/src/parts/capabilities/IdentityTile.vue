<!-- Session's identity mark, shared by the fleet board tile, the chat rail tile, and the chat's quick bar so all three stay identical. -->
<script setup lang="ts">
import { computed } from "vue";
import { tonePlate, toneWash } from "@intentic/ui";
import { useOriginSources } from "../../models/agent-status/originSources";
import { type SessionFacts, contextPressure, sessionKind } from "../../models/agent-status/sessionKind";
import type { ChildTally } from "../fleet/childCount";

// Undefined for a chat no agent stands behind yet: it reads as the everyday single agent, uncoloured.
// `children`, where given, is what the disc holds instead of the kind's glyph: the board card counts its family here
// (null when it started nothing), as its branch already says what kind of session it is.
// `initials`: what the disc says when it would say nothing else, for a host that shows no title beside it (a tile card).
const props = defineProps<{ session: SessionFacts | undefined; children?: ChildTally | null | undefined; initials?: string }>();
// The largest number the disc can hold at a readable size: two digits.
const MOST_COUNTED = 99;
const counted = computed(() => props.children !== undefined);
const originSources = useOriginSources();
const kind = computed(() => sessionKind(props.session, originSources.value));
// An amber wash and an amber mark as the context window fills, a solid amber plate once it is nearly spent (contextPressure).
// The wash alone vanishes on an 18px disc, so while filling the mark inside carries the colour: the kind's glyph, or for
// the everyday kind, which otherwise draws nothing, a dot.
const pressure = computed(() => contextPressure(props.session));
const fill = computed(() => {
    const level = pressure.value;
    return level === `full` ? tonePlate(`warning`) : level === `filling` ? toneWash(`warning`) : `bg-content/5 text-muted`;
});
// Children working right now, on any kind: a home running helpers says so as plainly as an orchestrator.
const running = computed(() => props.session?.subagents?.running ?? 0);
</script>

<template>
    <!-- ROUND, because this mark is worn inside a ring. The glyph is the kind, the wash how full its context is (sessionKind.ts). -->
    <span
        class="relative flex shrink-0 items-center justify-center rounded-full"
        :class="fill"
        :data-context-pressure="pressure"
        :data-session-kind="kind.name"
    >
        <!-- The family's total, live-tinted while any of it works. Past two digits a number only fits this disc too small to
             read ("99+" ran into the ring), so the agents glyph stands for a crowd and the label and hover keep the figure. -->
        <span
            v-if="children"
            role="img"
            :aria-label="children.hint"
            class="flex leading-none"
            :class="children.running > 0 && pressure !== `full` ? `text-link` : ``"
            data-children-count
        >
            <Icon v-if="children.total > MOST_COUNTED" name="subagents" aria-hidden="true" />
            <span v-else class="pt-px text-[0.625rem] font-semibold leading-none tabular-nums">{{ children.total }}</span>
        </span>
        <!-- The everyday kind draws nothing inside the disc: a mark on every card would tell none of them apart. -->
        <Icon v-else-if="!counted && kind.icon !== undefined" :name="kind.icon" aria-hidden="true" />
        <span v-else-if="pressure === `filling`" class="size-[0.45em] rounded-full bg-current" aria-hidden="true"></span>
        <!-- Where no title stands beside it, the title's initials are what tells one card from the next. -->
        <span v-else-if="initials" class="pt-px text-[0.5625rem] font-semibold leading-none" aria-hidden="true" data-initials>{{ initials }}</span>
        <!-- `ring-canvas` parts the count from the disc it overlaps, as every badge pinned to an avatar does. -->
        <span
            v-if="!counted && running > 0"
            class="absolute -right-1.5 -top-1 flex h-3 min-w-3 items-center justify-center rounded-full bg-content px-0.5 pt-px text-[0.5625rem] font-bold leading-none text-canvas tabular-nums ring-1 ring-canvas"
            aria-hidden="true"
            data-subagents-badge
            >{{ running }}</span
        >
    </span>
</template>
