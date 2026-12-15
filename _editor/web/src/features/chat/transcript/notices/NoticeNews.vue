<script setup lang="ts">
import type { TranscriptChildNews } from "@intentic/sandbox-contract/events/transcript";
import { Button, toneDot } from "@intentic/ui";
import { formatClock } from "@intentic/ui/format";
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { useAgents } from "../../../../models/fleet/useAgents";
import { boardRoute, deviceRoute } from "../../../../models/sandbox/devices/deviceLinks";
import NoticeMark from "./NoticeMark.vue";
import NoticeNewsTold from "./NoticeNewsTold.vue";
import { newsBlock, newsLabel, newsTone } from "./newsLines";

/* NEWS ABOUT SUBAGENTS on the owner's own edge (newsLines.ts says why), as an event rather than a voice: a hairline
   frame with no fill, so it never reads as the owner's bubble. Inside, one column of words hung off the mark: who (the
   subagent, or how many) and when, then one sentence saying what became of it and why, with the press that fixes the
   cause on the clock's edge. Each name opens into exactly what the agent was told. */

const props = defineProps<{
    // One piece of news, or news that arrived back to back (noticeLayout.ts ArrivalGroup), oldest first.
    rows: readonly ChatMessage[];
}>();

const router = useRouter();
const { agentById } = useAgents();

interface Line {
    readonly row: ChatMessage;
    readonly news: TranscriptChildNews;
}

const lines = computed((): Line[] => props.rows.flatMap((row) => (row.childNews === undefined ? [] : [{ row, news: row.childNews }])));
// A sibling a waiting subagent names is said by its card's title too.
const block = computed(() => newsBlock(lines.value.map((line) => line.news), (id) => agentById(id)?.title ?? id));
// One piece of news is headed by its subagent's own name; more, by how many, their names listed under.
const lone = computed(() => (lines.value.length === 1 ? lines.value[0] : undefined));

// A subagent by its title: the news's own where the sentence named one, else its card's, else its id.
const nameOf = (news: TranscriptChildNews): string => news.title ?? agentById(news.from)?.title ?? news.from;
const clockOf = (row: ChatMessage): string | undefined => (row.openedAt === undefined ? undefined : formatClock(row.openedAt));
const span = computed(() => {
    const first = lines.value[0];
    const last = lines.value.at(-1);
    const from = first === undefined ? undefined : clockOf(first.row);
    const to = last === undefined ? undefined : clockOf(last.row);
    return from === to || to === undefined ? from : `${from ?? ``}–${to}`;
});

const open = ref<number>();
const toggle = (line: Line): void => {
    open.value = open.value === line.row.id ? undefined : line.row.id;
};
// The runner's own page in Devices, where its Update button is; a name Devices does not hold falls back to the board there.
const openFix = (): void => {
    const runner = block.value.fix?.runner;
    void router.push(runner === undefined ? boardRoute() : deviceRoute(runner));
};
</script>

<template>
    <!-- One width for every block, a prompt's at most (85%, capped for a wide column), so blocks that follow one another
         share both edges instead of a ragged left one. -->
    <section class="ml-auto flex w-full max-w-[min(85%,36rem)] min-w-0 flex-col gap-0.5 rounded-xl border border-line px-3 py-2" data-notice-news>
        <!-- WHO AND WHEN, every part a line box of 1rem so the mark, the name's first line and the clock share a top. A
             long name wraps rather than losing its end; one subagent's name opens what it was told. -->
        <div class="flex min-w-0 items-start gap-2.5">
            <NoticeMark :tone="block.tone" :icon="block.icon" />
            <button
                v-if="lone"
                type="button"
                class="group/head flex min-w-0 flex-1 items-start gap-1.5 text-left"
                :aria-expanded="open === lone.row.id"
                @click="toggle(lone)"
            >
                <span class="line-clamp-2 min-w-0 text-xs leading-4 font-medium text-content">{{ nameOf(lone.news) }}</span>
                <Icon
                    name="chevron-down"
                    class="shrink-0 text-3xs text-subtle opacity-0 transition group-hover/head:opacity-100 group-focus-visible/head:opacity-100 max-md:opacity-100"
                    :class="open === lone.row.id && `rotate-180 opacity-100`"
                    aria-hidden="true"
                />
            </button>
            <span v-else class="min-w-0 flex-1 truncate text-xs leading-4 font-medium text-content">{{ block.heading }}</span>
            <span v-if="span" class="ml-3 shrink-0 text-2xs leading-4 text-subtle tabular-nums">{{ span }}</span>
        </div>

        <!-- WHAT BECAME OF IT AND WHY, on the name's edge, and the press that fixes it on the clock's. Where the two do not
             fit one line (a phone), the press drops under the sentence rather than squeezing it into a column. -->
        <div v-if="block.sentence || block.fix" class="flex min-w-0 flex-wrap items-center justify-end gap-x-3 pl-6.5">
            <span v-if="block.sentence" class="min-w-0 grow basis-48 text-2xs leading-relaxed text-muted">{{ block.sentence }}</span>
            <!-- `:label`, never words in the default slot beside `#icon` (NoticeArrival.vue says why). -->
            <Button v-if="block.fix" size="small" tier="quiet" class="-my-1 -mr-2 shrink-0" :label="block.fix.label" @click="openFix">
                <template #icon><Icon name="arrow-up-right" /></template>
            </Button>
        </div>

        <!-- A block's subagents, each opening what it was told. Where they say different things, each says its own,
             its tone a bead in the mark's column. -->
        <ul v-if="!lone" class="-mx-1.5 flex min-w-0 flex-col pt-0.5">
            <li v-for="line in lines" :key="line.row.id" class="min-w-0" data-notice-news-line>
                <button
                    type="button"
                    class="group/line flex min-h-6 w-full min-w-0 items-center gap-2.5 rounded-md px-1.5 text-left text-2xs hover:bg-overlay/60"
                    :aria-expanded="open === line.row.id"
                    @click="toggle(line)"
                >
                    <!-- On the name's line: in a narrow column, where the word wraps under it, the top line's middle. -->
                    <span class="flex h-5 w-4 shrink-0 items-center justify-center self-start @md:h-4 @md:self-center" aria-hidden="true">
                        <span v-if="!block.sentence" :class="toneDot(newsTone(line.news), `size-1.5 rounded-full`)" />
                    </span>
                    <!-- Name and word share a line in a wide column; in a narrow one the word goes under the name, on its
                         edge, rather than both being cut to a few letters. -->
                    <span class="flex min-w-0 flex-1 flex-col py-0.5 @md:flex-row @md:items-center @md:gap-3 @md:py-0">
                        <span class="min-w-0 flex-1 truncate text-content/85">{{ nameOf(line.news) }}</span>
                        <span v-if="!block.sentence" class="min-w-0 truncate text-subtle @md:max-w-[45%] @md:shrink-0">{{ newsLabel(line.news) }}</span>
                    </span>
                    <Icon
                        name="chevron-down"
                        class="shrink-0 text-3xs text-subtle opacity-0 transition group-hover/line:opacity-100 max-md:opacity-100"
                        :class="open === line.row.id && `rotate-180 opacity-100`"
                        aria-hidden="true"
                    />
                </button>
                <NoticeNewsTold v-if="open === line.row.id" :news="line.news" class="pt-0.5 pb-1.5 pl-8" />
            </li>
        </ul>

        <!-- One subagent's words, opened from its name above. -->
        <NoticeNewsTold v-if="lone && open === lone.row.id" :news="lone.news" class="pt-1 pl-6.5" />
    </section>
</template>
