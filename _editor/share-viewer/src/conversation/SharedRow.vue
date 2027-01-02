<script setup lang="ts">
import { copyCodeFromEvent, parseMarkdownParts, renderParsedMarkdown } from "@intentic/ui/markdown";
import ChatPlacedNote from "@intentic/web/features/chat/transcript/ChatPlacedNote.vue";
import ChatReply from "@intentic/web/features/chat/transcript/ChatReply.vue";
import ChatRowFrame from "@intentic/web/features/chat/transcript/ChatRowFrame.vue";
import ChatTodoList from "@intentic/web/features/chat/transcript/ChatTodoList.vue";
import ChatTurnAsides from "@intentic/web/features/chat/transcript/asides/ChatTurnAsides.vue";
import ChatNotice from "@intentic/web/features/chat/transcript/notices/ChatNotice.vue";
import ChatErrandLine from "@intentic/web/features/chat/transcript/prompt/ChatErrandLine.vue";
import ChatPrompt from "@intentic/web/features/chat/transcript/prompt/ChatPrompt.vue";
import { trailerOf } from "@intentic/web/features/chat/transcript/prompt/promptWords";
import ChatReviewCard from "@intentic/web/features/chat/transcript/review/ChatReviewCard.vue";
import type { MergedSteps } from "@intentic/web/features/chat/transcript/steps/stepGroups";
import { errandOf } from "@intentic/web/models/conversations/run/errands";
import type { ChatIncident } from "@intentic/web/models/conversations/transcript/chatIncidents";
import type { NoticeTier } from "@intentic/web/models/conversations/transcript/noticeLayout";
import { type BandTime, saidAtOf, stepsSpanOf } from "@intentic/web/models/conversations/transcript/rowTimes";
import { changedNothing, type ChatMessage, type ChecklistView, foldsIntoTurn } from "@intentic/web/models/conversations/transcript/transcript";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { linkToPlace } from "../link";
import CopyMark from "./CopyMark.vue";
import type { ConversationHost } from "./host";
import SharedAttachments from "./SharedAttachments.vue";
import SharedPage from "./SharedPage.vue";

// One row of a shared conversation: the pieces the chat draws the same row with (ChatMessageView.vue), and nothing of what
// only a live chat can offer on it: no pencil, no fork, no answer to give, nothing being written.

const props = defineProps<{
    message: ChatMessage;
    host: ConversationHost;
    // What was folded into the turn this row opens, for the line under it (ChatTurn.folded).
    folded?: readonly ChatMessage[] | undefined;
    checklistView?: ChecklistView | undefined;
    incident?: ChatIncident | undefined;
    noticeTier?: NoticeTier | undefined;
    arrivals?: readonly ChatMessage[] | undefined;
    steps?: MergedSteps | undefined;
    band?: BandTime | undefined;
    // Which prompt of the conversation it is, where a turn opens on it: what a link to it says.
    place?: number | undefined;
}>();
const emit = defineEmits<{ viewAttached: [path: string] }>();

const t = useT();
const linkHere = (): string => linkToPlace(window.location, props.place!);

const errand = computed(() => errandOf(props.message));
const trailer = computed(() => trailerOf(props.folded));
const band = computed((): BandTime => props.band ?? { id: props.message.id, at: saidAtOf(props.message), marked: false });

// Only the files the copy holds: a row of nothing would still take the bubble's gap.
const attached = computed(() => (props.message.attachments ?? []).filter((path) => props.host.pictures.picture(path, `view`)?.url !== undefined));
// One picture may stand beside the prompt where the column has the width for it (ChatPrompt).
const beside = computed(() => props.message.text !== `` && attached.value.length === 1);

// A snapshot that moved nothing is not a checklist event, so it draws no line at all.
const showsTodos = computed(
    () => (props.message.todos?.length ?? 0) > 0 && !(props.checklistView !== undefined && changedNothing(props.checklistView)),
);

// Parsed apart from the render, so a code block's colours landing re-draw the block and parse nothing again. No file-link
// decorator: there is no workspace to link into.
const parsed = computed(() => parseMarkdownParts(props.message.text));
const parts = computed(() => renderParsedMarkdown(parsed.value));
</script>

<template>
    <ChatPrompt
        v-if="message.role === `user` && errand === undefined"
        :message="message"
        :attached="attached.length > 0"
        :beside="beside"
        :trailer="trailer"
        :defers="foldsIntoTurn(message)"
    >
        <template #files="{ seat }">
            <SharedAttachments :paths="attached" :pictures="host.pictures" :class="seat" @view="emit(`viewAttached`, $event)" />
        </template>
        <template #tiles>
            <SharedAttachments :paths="attached" :pictures="host.pictures" tiles class="mr-1 self-start" @view="emit(`viewAttached`, $event)" />
        </template>
        <!-- Where the chat has its pencil. Not on the title the prompt rolls up into, which passes the marks of the answers above it. -->
        <template v-if="place !== undefined" #edit>
            <div class="chat-prompt-edit pointer-events-none absolute inset-y-0 left-full [.chat-title_&]:hidden">
                <CopyMark
                    icon="link"
                    :label="t(`viewer.save.copyLink`)"
                    :text="linkHere"
                    lit="opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                    class="chat-prompt-beside pointer-events-auto after:hidden max-md:h-10"
                />
            </div>
        </template>
    </ChatPrompt>

    <!-- The copy button of a code block lives inside v-html, so its press is heard here. -->
    <ChatRowFrame v-else :message="message" :tier="noticeTier" :band="band" :trailer="trailer" @click="copyCodeFromEvent" @pointerdown="copyCodeFromEvent">
        <ChatErrandLine v-if="errand" :errand="errand" :message="message" />
        <ChatNotice v-else-if="message.role === `notice`" :message="message" :tier="noticeTier" :arrivals="arrivals" :incident="incident" :band="band" />
        <template v-else>
            <ChatTurnAsides
                :thinking="message.thinking"
                :tools="message.tools"
                :live="false"
                :merged="steps"
                :time="band"
                :span="stepsSpanOf([message], band.at)"
            />
            <ChatTodoList v-if="showsTodos" :todos="message.todos!" :live="false" :view="checklistView" />
            <ChatReply v-if="message.text" :parts="parts" />
            <ChatPlacedNote v-if="message.placed" :words="t(`viewer.conversation.placed`)" />
            <SharedPage v-if="message.page" :page="message.page" :host="host.page" />
            <ChatReviewCard v-if="message.review" :review="message.review" />
        </template>
    </ChatRowFrame>
</template>
