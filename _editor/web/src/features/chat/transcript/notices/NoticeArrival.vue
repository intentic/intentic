<script setup lang="ts">
import { agentWordsBody } from "@intentic/sandbox-contract/events/agent-words";
import { Markdown, type Tip, toneInk, ui } from "@intentic/ui";
import { formatClock, formatDateTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useId } from "vue";
import { useAudience } from "../../../../app/useAudience";
import { useChatSurface } from "../../../../models/conversations/tools/chatToolSurface";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { leadName, sharedLead, wakeEntries } from "./noticeCard";
import NoticeMark from "./NoticeMark.vue";
import { noticePartsOf } from "./noticeParts";
import SandboxSenderFacts from "./sandbox/SandboxSenderFacts.vue";
import SandboxSenderMark from "./sandbox/SandboxSenderMark.vue";

/* WHAT ARRIVED FOR THE AGENT, drawn as what it is: words from somebody else, signed by their sender (noticeLayout.ts
   `arrival`). A subagent's report, another chat's message, a watch that fired: things that come IN are surfaces, the
   agent's own words stay bare, so the two never read as one voice. It replaced a grey sentence ('Subagent "…" finished
   on …') and a "Show the message" link on a second line (2026-11-25).
   ONE LINE, THEN THE WORDS ON A PRESS (2026-12-09): the words are addressed to the agent, and its next bubble answers
   them, so a report a screenful tall told the owner little and cost a screen each time (2026-12-03 folded it to a
   screenful with a fade; the owner still found it a wall). An arrival is one line now: what kind of thing it is in a
   word or two ("Subagent report", "Message from", "Watch"), whose it is, its first line as a preview where the column
   is wide enough, and when. The whole of it opens in place under that line, ending on one quiet line of the facts
   only a reader of the report needs (what checked its work, where it ran) and the way into the sender's chat. Only a
   failing check stays on the folded line: the rest is the common case, which an alarm on every report would bury.
   ANOTHER SANDBOX'S WORDS are one of these too (2026-12-22): a contact's task and its follow-ups stood in the owner's own
   bubble, a screenful each, closing on a line written for the agent. They wear that sandbox's face, are named as a task or
   a message from a sandbox, and lead to the contact on the Contacts page rather than to a chat here. They are what the
   conversation was asked, so a column too narrow for the preview beside the name keeps it on a line of its own under it:
   without it, a chat a contact drives read as answers to nothing.
   A fleet that reported back to back is one card, a row per sender in the same grammar. */

const props = defineProps<{
    // One arrival, or the reports that arrived back to back (ArrivalGroup), oldest first.
    rows: readonly ChatMessage[];
}>();

const t = useT();
const { audience, maker } = useAudience();
const surface = useChatSurface();

// SAFETY of `[0]!`: a group or an arrival is never empty (noticeLayout.ts draws a group at its first row).
const head = computed(() => props.rows[0]!);
const grouped = computed(() => props.rows.length > 1);
const partsOf = (row: ChatMessage) => noticePartsOf(row, audience.value);
const clockOf = (row: ChatMessage): string | undefined => (row.openedAt === undefined ? undefined : formatClock(row.openedAt));

// What kind of thing arrived, said before whose it is: the one fact a reader cannot get from a sender's title.
const kindOf = (row: ChatMessage): string => {
    const words = row.agentWords;
    if (words === undefined) {
        return t(`chat.noticeArrival.kind.watch`);
    }
    if (words.sandbox !== undefined) {
        return words.sandbox.sent === `task` ? t(`chat.noticeArrival.kind.sandboxTask`) : t(`chat.noticeArrival.kind.sandboxMessage`);
    }
    if (words.kind === `peer`) {
        return t(`chat.noticeArrival.kind.message`);
    }
    if (words.review === `review`) {
        return t(`chat.noticeArrival.kind.review`);
    }
    if (words.review === `test`) {
        return t(`chat.noticeArrival.kind.test`);
    }
    return maker.value ? t(`chat.noticeArrival.kind.plain.report`) : t(`chat.noticeArrival.kind.report`);
};

// What the other agent said, without the lines the sandbox wraps it in.
const bodyOf = (row: ChatMessage) => (row.agentWords === undefined ? undefined : agentWordsBody(row.agentWords.sent));
// Whether anything proved its work, in a word or two, its reason one hover away. Ink, never a pill: "not verified" is
// the common case, and an amber box on every report read as an alarm.
const VERIFICATION = {
    verified: { ink: toneInk(`success`), label: () => t(`chat.noticeArrival.verification.verified`), why: () => t(`chat.noticeArrival.verificationWhy.verified`) },
    failing: { ink: toneInk(`danger`), label: () => t(`chat.noticeArrival.verification.failing`), why: () => t(`chat.noticeArrival.verificationWhy.failing`) },
    unproven: { ink: toneInk(`warning`), label: () => t(`chat.noticeArrival.verification.unproven`), why: () => t(`chat.noticeArrival.verificationWhy.unproven`) },
    "no-code": { ink: `text-subtle`, label: () => t(`chat.noticeArrival.verification.noCode`), why: () => t(`chat.noticeArrival.verificationWhy.noCode`) },
} as const;
const verificationOf = (row: ChatMessage) => {
    const state = bodyOf(row)?.verification;
    if (state === undefined) {
        return undefined;
    }
    const { ink, label, why } = VERIFICATION[state];
    const tip: Tip = { title: label(), note: why() };
    return { label: label(), tip, ink, failing: state === `failing` };
};
// The outcome word, where the mark alone cannot say it: a plain finish is the green tick, and a peer's "sent a message"
// is what its kind already says.
const outcomeSaid = (row: ChatMessage): boolean => partsOf(row).tone !== `success`;
const outcomeShown = (row: ChatMessage): boolean => row.agentWords?.kind !== `peer`;
const whenOf = (row: ChatMessage): string | undefined => (row.openedAt === undefined ? undefined : formatDateTime(row.openedAt));
// What stands for words that never came: a child that ended without a report, or a sandbox that sent files alone.
const wordlessOf = (row: ChatMessage): string => {
    const files = row.agentWords?.sandbox?.files;
    return files === undefined ? t(`chat.noticeArrival.noReport`) : t(`chat.noticeArrival.files`, { count: files }, files);
};
// A report's first line, plain, as its preview on the folded line; one that said nothing says so.
const gistOf = (row: ChatMessage): string => {
    const body = bodyOf(row);
    if (body === undefined) {
        return ``;
    }
    const first = body.said.split(`\n`).find((line) => line.trim() !== ``);
    if (first === undefined) {
        return wordlessOf(row);
    }
    return first
        .replace(/^[\s#>*-]+/u, ``)
        .replaceAll(/\[([^\]]*)\]\([^)]*\)/gu, `$1`)
        .replaceAll(/[*_`]/gu, ``);
};

// The sender's chat, where it is still on the board; another sandbox's is not here.
const senderOf = ({ agentWords }: ChatMessage): string | undefined =>
    agentWords === undefined || agentWords.sandbox !== undefined || surface.conversationTitle?.(agentWords.from) === undefined ? undefined : agentWords.from;
const openSender = (row: ChatMessage): void => {
    const sender = senderOf(row);
    if (sender !== undefined) {
        surface.peekConversation?.(sender);
    }
};

// A fleet: its outcomes counted, a name the senders share said once over the rows, and the span they arrived in.
const entries = computed(() => wakeEntries(props.rows));
const lead = computed(() => sharedLead(entries.value));
const failed = computed(() => props.rows.filter((row) => row.agentWords?.failed === true).length);
const stopped = computed(() => props.rows.filter((row) => row.agentWords?.stopped === true).length);
const finished = computed(() => props.rows.length - failed.value - stopped.value);
const strokeOf = ({ agentWords }: ChatMessage): string => (agentWords?.failed === true ? `stroke-danger` : agentWords?.stopped === true ? `stroke-warning` : `stroke-success`);
const heading = computed(() => {
    const named = leadName(lead.value);
    return named === `` ? t(`chat.noticeArrival.reported`, { count: props.rows.length }, props.rows.length) : named;
});
const span = computed(() => {
    const first = clockOf(head.value);
    const last = clockOf(props.rows.at(-1)!);
    return first === last || last === undefined ? first : `${first ?? ``}–${last}`;
});
const nameOf = (row: ChatMessage): string => partsOf(row).subject.slice(lead.value.length);
const openRow = ref<number>();

// One arrival opens in place: its words whole (the press was the ask for all of them), or a watch's check output, the
// only evidence it fired.
const open = ref(false);
const bodyId = useId();
const opens = computed(() => bodyOf(head.value) !== undefined || head.value.watchWake !== undefined);
</script>

<template>
    <article class="chat-arrival chat-card w-full" :data-notice-arrival="grouped ? `group` : `single`">
        <!-- A fleet that reported back to back: the ring of outcomes, the name the senders share, the counts and the span. -->
        <template v-if="grouped">
            <header class="chat-card-header items-center text-xs">
                <span class="chat-mark" aria-hidden="true">
                    <!-- One arc per sender, in its outcome's colour, a gap between each: the fleet's verdict before a word. -->
                    <svg viewBox="0 0 20 20" class="size-[1.125rem] -rotate-90">
                        <circle
                            v-for="(row, index) in rows"
                            :key="row.id"
                            cx="10"
                            cy="10"
                            r="7.5"
                            fill="none"
                            stroke-width="3.2"
                            :class="strokeOf(row)"
                            :stroke-dasharray="`${(47.12 / rows.length - 2.4).toFixed(2)} 47.12`"
                            :stroke-dashoffset="(-index * (47.12 / rows.length)).toFixed(2)"
                        />
                    </svg>
                </span>
                <span class="flex min-w-0 items-center gap-2">
                    <!-- The kind, where the heading is the name the senders share rather than "5 subagents reported". -->
                    <!-- All three outcomes counted leave a narrow column no room for both, and the name says more. -->
                    <span v-if="lead" class="shrink-0 text-muted" :class="failed > 0 && stopped > 0 && `hidden @md:inline`" data-notice-kind>{{
                        maker ? t(`chat.noticeArrival.kind.plain.reports`) : t(`chat.noticeArrival.kind.reports`)
                    }}</span>
                    <span class="min-w-0 truncate font-medium text-content">{{ heading }}</span>
                    <span class="shrink-0 text-2xs font-medium" :class="toneInk(`success`)">{{ t(`chat.noticeArrival.finishedCount`, { count: finished }) }}</span>
                    <span v-if="failed > 0" class="shrink-0 text-2xs font-medium" :class="toneInk(`danger`)">{{
                        t(`chat.noticeArrival.failedCount`, { count: failed })
                    }}</span>
                    <span v-if="stopped > 0" class="shrink-0 text-2xs font-medium" :class="toneInk(`warning`)">{{
                        t(`chat.noticeArrival.stoppedCount`, { count: stopped })
                    }}</span>
                    <span class="min-w-1 flex-1" />
                    <span v-if="span" class="shrink-0 text-2xs text-subtle tabular-nums">{{ span }}</span>
                </span>
            </header>
            <ul class="chat-arrival-rows flex flex-col pb-2">
                <li v-for="row in rows" :key="row.id" data-notice-arrival-row>
                    <button
                        type="button"
                        :class="ui.menuRow({}, `group/row min-h-7 px-1.5 py-0 text-2xs`)"
                        :aria-expanded="openRow === row.id"
                        @click="openRow = openRow === row.id ? undefined : row.id"
                    >
                        <NoticeMark :tone="partsOf(row).tone" :icon="partsOf(row).icon" size="sm" />
                        <span class="max-w-[46%] min-w-12 shrink truncate text-content">{{ nameOf(row) }}</span>
                        <!-- Open, the report under the row starts with the same line: said once. -->
                        <span class="min-w-0 flex-1 truncate" :class="row.agentWords?.failed === true ? toneInk(`danger`) : `text-subtle`">{{
                            openRow === row.id ? `` : gistOf(row)
                        }}</span>
                        <span class="shrink-0 text-subtle tabular-nums">{{ clockOf(row) }}</span>
                        <Icon
                            name="chevron-down"
                            class="shrink-0 text-2xs text-subtle opacity-0 transition group-hover/row:opacity-100 max-md:opacity-100"
                            :class="openRow === row.id && `rotate-180 opacity-100`"
                            aria-hidden="true"
                        />
                    </button>
                    <!-- Its words, then one quiet line: the verdict on its work, where it ran and the way into its chat. -->
                    <div v-if="openRow === row.id" class="flex flex-col gap-1 pt-0.5 pb-2 pl-7">
                        <Markdown v-if="bodyOf(row)?.said" :source="bodyOf(row)!.said" class="chat-markdown chat-markdown-compact" />
                        <p v-else class="text-2xs text-subtle">{{ t(`chat.noticeArrival.noReport`) }}</p>
                        <div v-if="verificationOf(row) || partsOf(row).context || senderOf(row)" class="chat-arrival-meta flex flex-wrap items-center text-2xs">
                            <span v-if="verificationOf(row)" v-tooltip.top="verificationOf(row)!.tip" class="chat-arrival-part" :class="verificationOf(row)!.ink">{{ verificationOf(row)!.label }}</span>
                            <span v-if="partsOf(row).context" class="chat-arrival-part text-subtle">{{ partsOf(row).context }}</span>
                            <button
                                v-if="senderOf(row)"
                                type="button"
                                class="chat-arrival-part chat-arrival-link inline-flex items-center gap-1"
                                data-notice-open-chat
                                @click="openSender(row)"
                            >
                                {{ t(`chat.noticeCard.openChat`) }}<Icon name="arrow-up-right" class="text-3xs" aria-hidden="true" />
                            </button>
                        </div>
                    </div>
                </li>
            </ul>
        </template>

        <!-- One arrival: ONE LINE saying what kind of thing came in, whose it is, its first line where the column has room,
             and when; the whole line is the press that opens the rest in place. -->
        <template v-else>
            <component
                :is="opens ? `button` : `div`"
                :type="opens ? `button` : undefined"
                class="chat-card-header chat-arrival-line group/line w-full text-left text-xs"
                :class="head.agentWords?.sandbox ? `items-start` : `items-center`"
                :aria-expanded="opens ? open : undefined"
                :aria-controls="opens ? bodyId : undefined"
                data-notice-arrival-line
                @click="opens && (open = !open)"
            >
                <span class="chat-mark">
                    <SandboxSenderMark v-if="head.agentWords?.sandbox" :words="head.agentWords" />
                    <NoticeMark v-else :tone="partsOf(head).tone" :icon="partsOf(head).icon" />
                </span>
                <span class="flex min-w-0 flex-col">
                    <span class="flex min-w-0 items-center gap-2">
                        <!-- A sandbox's kind is the longest, and on a narrow panel it left the name four letters: there the kind gives way first. -->
                        <span class="text-muted" :class="head.agentWords?.sandbox ? `min-w-0 truncate` : `shrink-0`" data-notice-kind>{{ kindOf(head) }}</span>
                        <span
                            class="truncate font-medium text-content"
                            :class="head.agentWords?.sandbox ? `max-w-[45%] shrink-0` : `max-w-[60%] min-w-0`"
                            data-notice-words
                            >{{ partsOf(head).subject }}</span
                        >
                        <span v-if="partsOf(head).outcome && outcomeShown(head)" class="shrink-0 font-medium" :class="[toneInk(partsOf(head).tone), !outcomeSaid(head) && `sr-only`]">{{
                            partsOf(head).outcome
                        }}</span>
                        <!-- How long a watch waited: on a narrow column the name it watched needs the room more. -->
                        <span v-if="head.watchWake && partsOf(head).context" class="hidden shrink-0 text-subtle @md:inline">{{ partsOf(head).context }}</span>
                        <!-- Its first line, a preview to decide on: hidden while open, where the words under it start with it. -->
                        <span
                            class="hidden min-w-0 flex-1 truncate @md:inline"
                            :class="head.agentWords?.failed === true ? toneInk(`danger`) : `text-subtle`"
                            data-notice-gist
                            >{{ open ? `` : gistOf(head) }}</span
                        >
                        <span class="ml-auto flex shrink-0 items-center gap-2">
                            <span v-if="verificationOf(head)?.failing" class="text-2xs" :class="verificationOf(head)!.ink">{{ verificationOf(head)!.label }}</span>
                            <time v-if="clockOf(head)" class="text-2xs text-subtle tabular-nums" :title="whenOf(head)">{{ clockOf(head) }}</time>
                            <span class="flex w-3 justify-center">
                                <Icon
                                    v-if="opens"
                                    name="chevron-down"
                                    class="text-2xs text-subtle opacity-0 transition group-hover/line:opacity-100 group-focus-visible/line:opacity-100 max-md:opacity-100"
                                    :class="open && `rotate-180 opacity-100`"
                                    aria-hidden="true"
                                />
                            </span>
                        </span>
                    </span>
                    <span v-if="head.agentWords?.sandbox && !open" class="truncate text-subtle @md:hidden" data-notice-gist-under>{{ gistOf(head) }}</span>
                </span>
            </component>
            <!-- Opened: the words whole, then one quiet line of what only a reader of them needs and the way into the sender's chat. -->
            <div v-if="open" :id="bodyId" class="chat-card-body flex flex-col gap-2 pt-0">
                <template v-if="bodyOf(head) !== undefined">
                    <Markdown v-if="bodyOf(head)!.said" :source="bodyOf(head)!.said" class="chat-markdown chat-markdown-compact" />
                    <!-- Files sent alone are said by the facts below. -->
                    <p v-else-if="!head.agentWords?.sandbox" class="text-2xs text-subtle">{{ t(`chat.noticeArrival.noReport`) }}</p>
                </template>
                <pre
                    v-else-if="head.watchWake"
                    class="chat-inset max-h-48 overflow-auto rounded-md px-2.5 py-1.5 text-2xs leading-relaxed whitespace-pre-wrap select-text"
                    data-notice-watch-sent
                    >{{ head.watchWake.sent }}</pre
                >
                <div v-if="head.agentWords?.sandbox" class="chat-arrival-meta flex flex-wrap items-center text-2xs" data-notice-arrival-foot>
                    <SandboxSenderFacts :words="head.agentWords" />
                </div>
                <div v-else-if="verificationOf(head) || (head.agentWords && partsOf(head).context) || senderOf(head)" class="chat-arrival-meta flex flex-wrap items-center text-2xs" data-notice-arrival-foot>
                    <span v-if="verificationOf(head)" v-tooltip.top="verificationOf(head)!.tip" class="chat-arrival-part" :class="verificationOf(head)!.ink">{{ verificationOf(head)!.label }}</span>
                    <span v-if="head.agentWords && partsOf(head).context" class="chat-arrival-part text-subtle">{{ partsOf(head).context }}</span>
                    <button v-if="senderOf(head)" type="button" class="chat-arrival-part chat-arrival-link inline-flex items-center gap-1" data-notice-open-chat @click="openSender(head)">
                        {{ t(`chat.noticeCard.openChat`) }}<Icon name="arrow-up-right" class="text-3xs" aria-hidden="true" />
                    </button>
                </div>
            </div>
        </template>
    </article>
</template>
