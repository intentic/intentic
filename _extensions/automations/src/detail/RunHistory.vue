<!-- What an automation did, newest on top: each run in its own agent's closing words, or why it did not get that far, with
     repeats folded into one entry. -->
<script setup lang="ts">
import type { AutomationRun } from "@intentic/sandbox-contract/schemas/automations";
import { formatDateTime, Icon, toneDot, toneInk, ui } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { since } from "../cronSchedule";
import { host } from "../host";
import { outcomeVerb, type RunEntry, runEntries } from "./runHistory";
import { t } from "../i18n.js";

const { runs } = defineProps<{ runs: readonly AutomationRun[] }>();

// Enough to see a pattern, few enough that the history never outgrows the instructions beside it.
const FOLDED = 5;
const all = ref(false);
const entries = computed(() => runEntries(runs));
const shown = computed(() => (all.value ? entries.value : entries.value.slice(0, FOLDED)));

// Only a failure carries hue, as on the row: a page that is normally fine would otherwise go green everywhere.
const DOT = {
    completed: toneDot(`success`),
    error: toneDot(`danger`),
    skipped: `bg-content/25`,
    interrupted: toneDot(`warning`),
    carried: `bg-content/25`,
} satisfies Record<AutomationRun[`outcome`], string>;
const INK = {
    completed: `text-muted`,
    error: toneInk(`danger`),
    skipped: `text-muted`,
    interrupted: `text-muted`,
    carried: `text-muted`,
} satisfies Record<AutomationRun[`outcome`], string>;
// A guard-skip has no conversation to open.
const open = (entry: RunEntry): void => {
    if (entry.newest.conversationId !== undefined) {
        host().chat.openSession(entry.newest.conversationId);
    }
};
</script>

<template>
    <p v-if="runs.length === 0" class="text-sm text-subtle">{{ t(`automationRow.nothingYetRunNow`) }}</p>
    <div v-else class="flex flex-col">
        <ol class="-mx-2 flex flex-col">
            <li v-for="(entry, index) in shown" :key="entry.newest.at" class="relative">
                <!-- The thread between marks, so the entries read as one history rather than a list of unrelated lines. -->
                <span v-if="index < shown.length - 1" class="absolute bottom-0 left-3 top-5 w-px bg-line" aria-hidden="true"></span>
                <component
                    :is="entry.newest.conversationId ? `button` : `div`"
                    :type="entry.newest.conversationId ? `button` : undefined"
                    class="group/item relative flex w-full items-start gap-3 rounded-md px-2 py-1.5 text-left"
                    :class="entry.newest.conversationId ? `cursor-pointer hover:bg-content/5` : ``"
                    :aria-label="entry.newest.conversationId ? t(`automationRow.openTranscriptRun`, { at: formatDateTime(entry.newest.at) }) : undefined"
                    @click="open(entry)"
                >
                    <span class="mt-1.5 size-2 shrink-0 rounded-full ring-2 ring-card" :class="DOT[entry.outcome]" aria-hidden="true"></span>
                    <!-- The times are a column of their own with room for one, and under the words on a phone, which needs the width to read. -->
                    <span class="flex min-w-0 flex-1 flex-col gap-0.5 @md:flex-row @md:items-baseline @md:gap-3">
                        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                            <!-- The newest is what the row was opened for, so it is said nearly whole and in full ink. -->
                            <span
                                v-if="entry.words"
                                class="text-sm leading-relaxed break-words"
                                :class="index === 0 ? `line-clamp-5 text-content` : `line-clamp-2 text-muted`"
                                >{{ entry.words }}</span
                            >
                            <span v-else class="text-sm leading-relaxed first-letter:uppercase" :class="INK[entry.outcome]">{{ outcomeVerb(entry.outcome) }}</span>
                            <!-- Wrapped, not cut to one line: the reason is the part of a failure anybody opens this to read. -->
                            <span v-if="entry.reason" class="line-clamp-2 text-xs leading-relaxed break-words text-subtle">{{ entry.reason }}</span>
                        </span>
                        <span class="flex shrink-0 items-center gap-2 text-2xs tabular-nums text-subtle">
                            <span
                                v-if="entry.count > 1"
                                class="rounded-sm bg-content/5 px-1 text-muted"
                                v-tooltip.top="{ title: t(`runHistory.inARow`, { count: entry.count }), note: t(`runHistory.firstAt`, { at: formatDateTime(entry.oldestAt) }) }"
                                >×{{ entry.count }}</span
                            >
                            <span v-tooltip.top="formatDateTime(entry.newest.at)">{{ since(entry.newest.at) }}</span>
                            <!-- Its place is kept where there is nothing to open, so the times stand in one column. -->
                            <Icon
                                name="arrow-up-right"
                                :class="entry.newest.conversationId ? `opacity-40 transition group-hover/item:opacity-100` : `opacity-0`"
                            />
                        </span>
                    </span>
                </component>
            </li>
        </ol>
        <button v-if="entries.length > FOLDED" type="button" :class="ui.textButton()" class="mt-1 self-start" @click="all = !all">
            {{ all ? t(`runHistory.showFewer`) : t(`runHistory.showAll`, { count: runs.length }) }}
        </button>
    </div>
</template>
