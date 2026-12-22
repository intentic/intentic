<script setup lang="ts">
import { MarkdownParts } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { AWAY_MINUTES_DEFAULT, type NightAnswer } from "@intentic/sandbox-contract/schemas/when-away";
import { planParts } from "@intentic/sandbox-contract/text/title";
import { computed } from "vue";
import { useMarkdown } from "../../../../lib/markdown/useMarkdown";
import { prosePicture } from "../../../../models/workspace/home/thumbnails";
import { NEED_ICONS } from "../../../../models/needs/needStatus";
import { useNeeds } from "../../../../models/needs/useNeeds";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import ChatCard from "../../../../components/ChatCard.vue";
import ChatDocumentBody from "./ChatDocumentBody.vue";
import { documentDrawn, documentTitled, planStatus } from "./cardStatus";

// The plan and nothing to press: its two answers are in the dock pinned over the composer (ChatAskDock), the one place
// they stand. There they are on screen at any scroll position (a long plan's own foot is below the fold on a phone), and
// they carry the notes in the box, which a press down here could not. The shared card props (`settling`, `reply`) are
// not declared, and not let fall onto the card either.
defineOptions({ inheritAttrs: false });

const t = useT();

// Why the plan went ahead without the reader, in their words: they had said they were leaving, nobody had been at the editor
// for a while, or, on a card from before 2026-12-22, their night hours were on.
const awayLine = ({ away, left, minutes = AWAY_MINUTES_DEFAULT, until }: NightAnswer): string => {
    if (away !== true) {
        return t(`chat.chatPlanCard.nightApproved`, { until });
    }
    return left === true ? t(`chat.chatPlanCard.leftApproved`) : t(`chat.chatPlanCard.awayApproved`, { minutes });
};

const props = defineProps<{ message: ChatMessage }>();
const card = computed(() => props.message.plan!);

const { conversation } = usePaneView();
// The body arrives whole with the card, so it never streams.
const plan = useMarkdown(
    () => planParts(card.value.text).body,
    false,
    () => conversation.value.scope.value,
    prosePicture,
);
const title = computed(() => planParts(card.value.text).title ?? t(`chat.chatPlanCard.proposedPlan`));

// What the agent asked people for before presenting this (docs/architecture/needs.md): said on the plan, so approving it
// is read beside what it still waits on, and every one is answered in the same sitting rather than mid-run.
const { openFor } = useNeeds();
const needs = openFor(() => conversation.value.conversationId);
</script>

<template>
    <!-- The plan's own heading, not prose; the body below repeats it. -->
    <ChatCard icon="list-check" icon-class="text-link" :title="title" :status="planStatus(card)">
        <div class="md-prose chat-markdown chat-markdown-compact chat-card-body">
            <MarkdownParts :parts="plan" />
        </div>
        <!-- Shown only when the model wrote the plan to a file and summarized it in the adjacent prose (agent.ts). -->
        <ChatDocumentBody
            v-if="card.document"
            :document="card.document"
            foldable
            in-card
            :open="!documentDrawn(message, card.document)"
            :titled="documentTitled(title, card.document)"
            max-height="min(58dvh, 40rem)"
            class="chat-card-doc-top-rule chat-card-doc-bottom-rule"
        />
        <!-- Approved for a reader who was away, a plan the agent chose to make (agent/away). -->
        <p v-if="card.night" class="chat-card-row flex items-start gap-1.5 text-2xs leading-snug text-muted">
            <Icon name="moon" class="shrink-0 text-2xs" />{{ awayLine(card.night) }}
        </p>
        <div v-if="card.status === 'pending' && needs.length > 0" class="chat-card-row flex flex-col gap-1 text-2xs">
            <span class="font-medium text-content">{{ t(`needs.plan.alsoWaiting`, { count: needs.length }, needs.length) }}</span>
            <span v-for="need in needs" :key="need.id" class="flex items-center gap-1.5 text-content/85"><Icon :name="NEED_ICONS[need.subject.kind]" class="text-warning" />{{ need.title }}</span>
            <span class="text-subtle">{{ t(`needs.plan.answerThere`) }}</span>
        </div>
    </ChatCard>
</template>
