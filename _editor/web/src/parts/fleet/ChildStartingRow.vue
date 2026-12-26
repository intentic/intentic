<!-- A SPAWNED CHILD THAT IS NOT AN AGENT YET, drawn in its parent's tray where its own row will arrive (childFold
     startingChild). The daemon files a child the moment its parent asks for it, but the fleet holds it only once its first
     turn begins, and a start can wait minutes before that: on the owner's answer, behind its lane's first child until a
     provider nothing had proven answers (fan-out-governor.ts), for a seat or for memory. Four children the owner had just
     allowed were nowhere on the board for a minute and a half, which read as a start that broke. Dashed, as every place
     something will go (LaunchCard, FirstAgentSlot), so it never passes for an agent with a chat of its own. ChildRow's own
     layout, so the row that replaces it lands where this one stood.
     Its press opens what there is so far in its parent's column, as an in-process subagent's does (ChatSubagentPane): what
     its parent asked of it, the model and tier it will run at, and why it has not started. It had no press until
     2026-12-18, and a tray of six children queued behind a seat left the owner no way to read what any of them was for. -->
<script setup lang="ts">
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { formatElapsed } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { computed } from "vue";
import { markSegments } from "../../lib/markSegments";
import { childLook } from "../../models/fleet/board/childLook";
import { childSubject, vPeek } from "../../models/fleet/board/peek";
import { waitTip } from "../../models/fleet/launches/childWait";
import RunFacts from "./RunFacts.vue";

const props = defineProps<{
    child: SubagentSession;
    // What it asked has its parent's column on screen (the chat's subagent view), as a row's `selected` means it.
    selected: boolean;
    // The provider the card above it runs on, for a roster row that names none.
    provider: AgentProvider;
    needle: string;
    matchCase: boolean;
    // One of a query's results, which names no model (ChildRow's `found`).
    found?: boolean;
    // The surface raises one peek for whatever the pointer rests on, as ChildRow's `peeks`.
    peeks?: boolean;
}>();
const emit = defineEmits<{ open: [] }>();

const now = useNow(() => true);
const look = computed(() => childLook(props.child, props.provider));
const peeked = () => childSubject(props.child, props.provider);
const tip = computed(() =>
    props.child.waits === undefined
        ? { title: look.value.glyph.label, note: look.value.hint }
        : waitTip(props.child.waits, look.value.run?.provider ?? props.provider, now.value),
);
const titleRuns = computed(() => markSegments(look.value.title, props.matchCase ? props.needle : props.needle.toLowerCase(), props.matchCase));
</script>

<template>
    <button
        type="button"
        :aria-label="`${look.title}: ${look.glyph.label}`"
        class="child-row ui-row-select @container flex min-h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left outline-1 -outline-offset-1 outline-dashed outline-line-strong max-md:min-h-10"
        :class="{ 'ui-row-select-on': selected }"
        v-peek="peeks === true ? peeked : undefined"
        data-starting-child
        @click="emit(`open`)"
    >
        <span class="min-w-0 flex-1 text-xs text-muted" :class="found ? 'line-clamp-2 py-1' : 'truncate'" v-tooltip.top="look.titleHint">
            <span v-for="(part, at) in titleRuns" :key="at" :class="part.hit ? 'rounded-sm bg-primary-600/30 text-content' : ''">{{ part.text }}</span>
        </span>
        <span v-if="look.run !== undefined && !found" class="flex shrink-0 items-center text-2xs text-subtle" data-fact="model">
            <RunFacts :run="look.run" columns />
        </span>
        <!-- What it starts on, and the figures behind it: the clock's hover, as a working row's says what it does. -->
        <span v-tooltip.top="tip" data-fact="standing" class="flex shrink-0 items-center gap-1.5 text-2xs text-subtle">
            <Icon :name="look.glyph.icon" :spin="look.glyph.spin" aria-hidden="true" class="shrink-0" :class="look.glyph.class" />
            <span class="min-w-12 text-right tabular-nums">{{ formatElapsed((now - child.startedAt) / 1000) }}</span>
        </span>
    </button>
</template>
