<script setup lang="ts">
import { ui } from "@intentic/ui";
import type { AccessLine } from "./accessDiff";
import { changeMethod, readsOnly, routeVerb } from "./extensionRoutes";

// The lines of one side of an access diff, in two columns: what a route may do in a word (Reads, Changes) and where, so
// the words read down one edge and the paths down the next. A power that is a sentence takes the whole line.

const { lines, gone = false } = defineProps<{
    lines: readonly AccessLine[];
    /** Given up rather than asked for: struck through, in no ink of its own. */
    gone?: boolean;
}>();
</script>

<template>
    <ul class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5" :class="gone ? `line-through` : ``">
        <li v-for="line in lines" :key="line.key" class="col-span-2 grid grid-cols-subgrid items-baseline">
            <template v-if="line.kind === `routes`">
                <span :class="gone ? `` : readsOnly(line.method) ? `text-muted` : `text-warning`">{{ routeVerb(line.method) }}</span>
                <span class="flex min-w-0 flex-wrap items-baseline gap-1 font-mono">
                    <span v-if="changeMethod(line.method)" :class="gone ? `` : `text-muted`">{{ changeMethod(line.method) }}</span>
                    <span class="break-all" :class="gone ? `` : `text-muted`">{{ line.parent }}</span>
                    <span v-for="leaf in line.leaves" :key="leaf" :class="ui.token({ words: true }, gone ? `` : `text-content`)">{{ leaf }}</span>
                </span>
            </template>
            <template v-else>
                <span class="col-span-2 min-w-0 first-letter:uppercase" :class="gone ? `` : `text-content`">{{ line.sentence }}</span>
                <div v-if="line.kind === `agent-runs` && $slots[`jobs`]" class="col-span-2 mt-1.5 min-w-0 border-l border-line pl-3"><slot name="jobs" /></div>
            </template>
        </li>
    </ul>
</template>
