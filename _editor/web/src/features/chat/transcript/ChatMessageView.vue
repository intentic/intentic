<script setup lang="ts">
import { ui, useDevice } from "@intentic/ui";
import { copyCodeFromEvent } from "@intentic/ui/markdown";
import { basename } from "@intentic/ui/path";
import { REQUEST_FIELDS } from "@intentic/sandbox-contract/events/transcript";
import { computed, defineAsyncComponent, ref } from "vue";
import { loadChunk } from "@intentic/ui/chunk";
import { attachmentPreview } from "../drafts/attachmentPreviews";
import { errandOf } from "../../../models/conversations/run/errands";
import { allowedAsStep, changedNothing, type ChatMessage, type ChecklistView, foldsIntoTurn } from "../../../models/conversations/transcript/transcript";
import { pressProse } from "./prosePress";
import { type BandTime, saidAtOf, stepsSpanOf } from "../../../models/conversations/transcript/rowTimes";
import { type CardAnswer, requestIdOf } from "../../../models/conversations/session/cardReplies";
import { useMarkdown } from "../../../lib/markdown/useMarkdown";
import { prosePicture } from "../../../models/workspace/home/thumbnails";
import { useShieldedMarks } from "../panel/privacy/useShieldedWords";
import { claimInText, openClaimed } from "../../../workbench/side/sideLinks";
import { usePaneView } from "../../../models/conversations/panel/useChat-view";
import { useAudience } from "../../../app/useAudience";
import ChatAttachmentStrip from "../composer/ChatAttachmentStrip.vue";
import ChatReadAloud from "../voice/ChatReadAloud.vue";
import ChatPinnedAttachments from "./attachments/ChatPinnedAttachments.vue";
import ChatViewingChip from "./attachments/ChatViewingChip.vue";
import ChatErrandLine from "./prompt/ChatErrandLine.vue";
import ChatPrompt from "./prompt/ChatPrompt.vue";
import ChatPromptEdit from "./prompt/ChatPromptEdit.vue";
import ChatSystemPrompt from "./prompt/ChatSystemPrompt.vue";
import { trailerOf } from "./prompt/promptWords";
import NeedCard from "../../needs/NeedCard.vue";
import { CARDS } from "./cards/cardComponents";
import ChatAskStub from "../panel/asks/ChatAskStub.vue";
import { useAskDock } from "../panel/asks/askDock";
import ChatPlacedNote from "./ChatPlacedNote.vue";
import ChatReply from "./ChatReply.vue";
import ChatRowFrame from "./ChatRowFrame.vue";
import ChatNotes from "./asides/ChatNotes.vue";
import ChatTodoList from "./ChatTodoList.vue";
import ChatTurnAsides from "./asides/ChatTurnAsides.vue";
import { isFreshStart } from "./notices/noticeLook";
import ChatNotice from "./notices/ChatNotice.vue";
import NoticeMemory from "./notices/NoticeMemory.vue";
import type { NoticeTier } from "../../../models/conversations/transcript/noticeLayout";
import { isMemoryHold } from "./held/heldQueue";
import type { ChatIncident } from "../../../models/conversations/transcript/chatIncidents";
import ChatPromptAuthor from "./ChatPromptAuthor.vue";
import type { MergedSteps } from "./steps/stepGroups";
import { useT } from "@intentic/ui/i18n";

// Renders one transcript entry (user bubble, notice line, or assistant turn stack) of a live chat: the pieces a published
// page draws it with too (ChatPrompt, ChatErrandLine, ChatNotice, ChatTurnAsides, ChatReply), with what only the chat has
// to offer on them. Card answers go through the pane's conversation (CardReplies); per-message UI state lives here.

const t = useT();

const props = defineProps<{
    message: ChatMessage;
    streaming: boolean;
    // Messages folded into this turn (continue-nudges, errands), set only on the opening message (ChatTurn.folded).
    folded?: readonly ChatMessage[];
    // Row would be discarded by the pending edit (ChatPane's `doomed`); a preview only, not an actual state change.
    doomed?: boolean;
    // How this row's checklist snapshot draws (transcript.ts); absent draws the list in full.
    checklistView?: ChecklistView;
    // A conversation's first message: the Context glyph beside it opens everything the chat was told before its first word
    // (ChatSystemPrompt), the notes this message went out with included, so it draws no paperclip of its own.
    opening?: boolean;
    // The refusal incident this row stands for, the rows before it folded away (chatIncidents.ts).
    incident?: ChatIncident | undefined;
    // A step group's band stands for this row's own run (steps/stepGroups.ts), and how it is drawn here.
    steps?: MergedSteps | undefined;
    // How a notice row is drawn (noticeLayout.ts); a row drawn outside a pane's layout is a plain line.
    noticeTier?: NoticeTier | undefined;
    // The rows drawn as one here (noticeLayout.ts ArrivalGroup): the reports, or news about subagents, that arrived back to
    // back with this one, or what was said of the background job this row is about.
    arrivals?: readonly ChatMessage[] | undefined;
    // What the row's band says of when it was (useStepGroups), where the pane laid its bands out: its own moment, or that of
    // the next row, when the words its steps led to are there.
    band?: BandTime | undefined;
}>();

// A fresh start's divider opens the notes it holds from its own Context glyph (NoticeFreshStart), except for a reader of
// plain words, who is not shown the system prompt that opens with them.
const { maker } = useAudience();
const contextOnDivider = computed(() => isFreshStart(props.message) && !maker.value);

// The notes this message went out with. Beside the reader's own bubble they are a paperclip next to the time it was sent, and
// open under it, where the press was; a row with no bubble has the figure on the spine above it (ChatNotes).
const notes = computed(() => (props.opening || contextOnDivider.value ? undefined : props.message.notes?.length ? props.message.notes : undefined));
const bubbled = computed(() => props.message.role === `user` && errand.value === undefined);
const notesOpen = ref(false);

// A snapshot that moved nothing is not a checklist event, so it draws no line at all — not an empty one.
const showsTodos = computed(
    () => (props.message.todos?.length ?? 0) > 0 && !(props.checklistView !== undefined && changedNothing(props.checklistView)),
);

const { conversation, ending } = usePaneView();

// The card this row holds, if any: every button on it answers through the chat's one reply (CardReplies).
const requestId = computed(() => requestIdOf(props.message));
// Gates a card's other buttons while one answer is in flight; the pressed button already holds itself (kit's Button).
const settling = computed(() => requestId.value !== undefined && conversation.value.requests.isReplying(requestId.value));
const reply = async (answer: CardAnswer): Promise<void> => {
    if (requestId.value !== undefined) {
        await (dock?.give(requestId.value, answer) ?? conversation.value.requests.reply(requestId.value, answer));
    }
};

// What a row draws inline (a page, a review's findings): loaded the first time a chat draws one, since most never do.
const ChatInlineBlocks = defineAsyncComponent(() => loadChunk(() => import(`./ChatInlineBlocks.vue`)));

// The card this row holds, by its field (CARDS); a row holds at most one, and none where its step stands for it.
const card = computed(() => (allowedAsStep(props.message) ? undefined : REQUEST_FIELDS.find((field) => props.message[field] !== undefined)));

// The ask this row was made in, by the key the dock above the composer lists it under: a card, or a need it raised.
// While the dock carries that ask's whole card, the row draws a one-line stub in its place (ChatAskStub), so one live
// card is never drawn twice; answered, the row draws the settled card, which is the record.
const dock = useAskDock();
const askKey = computed(() => {
    if (card.value !== undefined && requestId.value !== undefined) {
        return `card:${requestId.value}`;
    }
    return props.message.role === `notice` && props.message.need !== undefined ? `need:${props.message.need.id}` : undefined;
});
const stubbed = computed(() => askKey.value !== undefined && dock?.holds(askKey.value) === true);

const { mobile } = useDevice();

// One renderer per message, held for the component's life; file links resolve in the chat's own checkout.
// The words through a computed: a tool or thinking patch replaces the row object with the same text, and a computed
// that returns an equal string wakes nothing, so the live bubble's tail is not re-parsed for a frame that did not write.
const words = computed(() => props.message.text);
const body = useMarkdown(
    words,
    () => props.streaming,
    () => conversation.value.scope.value,
    prosePicture,
    () => props.message.artifacts,
);
// A finished reply's values its model only ever read as tokens, marked, with a hover saying so (useShieldedWords.ts).
const shielded = useShieldedMarks(body, () => props.message.role === `assistant` && !props.streaming);

// Delegated listener for markdown's copy buttons, file links and links a side view claims (inside v-html); bound to
// press, since a live rerender can destroy the button before click fires.
const onMarkdownClick = (event: MouseEvent): void => pressProse(event, conversation.value.conversationId);

// Still being written into: live, and nobody has ended the turn. A Stop takes every spinner in the bubble down at the
// press (a tool still letting go reads unfinished, as it will once settled); whatever the stream's tail still brings is
// drawn all the same.
const live = computed(() => props.streaming && ending.value === undefined);

// A message folded into the turn above it draws no title of its own (ChatPrompt).
const defers = computed(() => foldsIntoTurn(props.message));

// An errand is a prompt the app sent on the user's behalf (errands.ts): named in one quiet line, since a turn nobody
// typed still has to appear as a turn, with the words it actually sent out on the mark beside it.
const errand = computed(() => errandOf(props.message));

// What an errand is about, when its prompt names something a side view can show (a ci-fix errand's failing run): one
// press on its line opens it beside the chat, so the conversation fixing it and the thing it fixes share a screen.
const errandSubject = computed(() => (errand.value === undefined ? undefined : claimInText(props.message.text)));
const trailer = computed(() => trailerOf(props.folded));

// Resolves thumbnails by path: an object URL minted here if staged locally, else re-minted from workspace bytes.
const attachmentThumbs = computed(() =>
    (props.message.attachments ?? []).map((path) => ({ name: basename(path), path, previewUrl: attachmentPreview(path) })),
);

// Whether a single image attachment may sit beside the prompt instead of stacking above it (width is handled separately
// by the @lg container query):
// - exactly one attachment, since beside costs only the taller of the two
// - an image, since anything else is a filename chip that needs its own width
// - a prompt to align against
const attachmentsAside = computed(
    () => props.message.text.length > 0 && attachmentThumbs.value.length === 1 && attachmentThumbs.value[0]?.previewUrl !== undefined,
);

const band = computed((): BandTime => props.band ?? { id: props.message.id, at: saidAtOf(props.message), marked: false });
// The glyph in that margin: to a pointer on the message or focus, dimmed on a phone, and for as long as its list is open.
const asideFade = computed(
    () =>
        `transition focus-visible:opacity-100 group-hover:opacity-100 ${notesOpen.value ? `opacity-100` : mobile.value ? `opacity-40` : `opacity-0`}`,
);
</script>

<template>
    <!-- The user speaking, in a bubble that becomes its turn's title, with what this chat offers on it: the chip of what they
         had open, its files, who typed it once more than one person speaks here, what went out with it, and the pencil. -->
    <ChatPrompt
        v-if="bubbled"
        :message="message"
        :attached="attachmentThumbs.length > 0"
        :beside="attachmentsAside"
        :trailer="trailer"
        :defers="defers"
        :doomed="doomed"
    >
        <template v-if="message.editorContext" #before><ChatViewingChip :context="message.editorContext" /></template>
        <template #files="{ seat }"><ChatAttachmentStrip :attachments="attachmentThumbs" :class="seat" /></template>
        <template #tiles><ChatPinnedAttachments :attachments="attachmentThumbs" class="mr-1 self-start" /></template>
        <template #author><ChatPromptAuthor :message="message" /></template>
        <template v-if="notes || opening" #margin>
            <!-- No card on this paperclip. The time stands in the same margin, and the card sat on it. The press opens the notes;
                 the name stays for a pointer that does not see the glyph. The spine's own paperclip keeps the card: nothing shares its spot. -->
            <button
                v-if="notes"
                type="button"
                :class="ui.iconButton({ size: `xs`, tone: `subtle`, on: notesOpen }, asideFade)"
                :aria-expanded="notesOpen"
                :aria-label="t(`chat.chatNotes.sentMessage`)"
                @click="notesOpen = !notesOpen"
            >
                <Icon name="paperclip" class="text-2xs" />
            </button>
            <ChatSystemPrompt v-else :conversation-id="conversation.conversationId" :notes="message.notes" :class="asideFade" />
        </template>
        <template #edit><ChatPromptEdit :message="message" /></template>
    </ChatPrompt>

    <template v-else>
        <!-- The context the sandbox sent with a message that has no bubble stands ABOVE it, because it went out first: the wire
             message is the notes, a `---`, then the words (turn-preamble.ts withTurnPreamble). `chat-notes-row`: shut, it is no
             row at all, just its paperclip in the left gutter in the seam above the message (chat.css). -->
        <div v-if="notes" class="chat-message chat-notes-row chat-stack flex flex-col" :class="{ 'chat-doomed': doomed }">
            <ChatNotes v-model:open="notesOpen" :notes="notes" figure />
        </div>

        <!-- Delegated markdown controls (copy buttons, file links), since both live inside v-html. -->
        <!-- `data-ask-row` names the ask this row was made in, so the dock above the composer can bring it on screen (ChatAskDock). -->
        <ChatRowFrame
            :message="message"
            :streaming="streaming"
            :doomed="doomed"
            :tier="noticeTier"
            :band="band"
            :trailer="trailer"
            :data-ask-row="askKey"
            @click="onMarkdownClick"
            @pointerdown="copyCodeFromEvent"
        >
            <ChatErrandLine v-if="errand" :errand="errand" :message="message">
                <button
                    v-if="errandSubject !== undefined"
                    type="button"
                    class="ui-chip ui-chip-sm shrink-0 font-medium"
                    v-tooltip.top="t(`chat.chatMessageView.openBeside`)"
                    @click="openClaimed(errandSubject, $event.currentTarget as Element)"
                >
                    <Icon name="layout-right" class="text-2xs" />
                    {{ errandSubject.label }}
                </button>
            </ChatErrandLine>
            <template v-else-if="message.role === 'notice'">
                <!-- A low-memory hold: one line for a turn the sandbox kept, nothing for words the queue holds. -->
                <NoticeMemory v-if="isMemoryHold(message)" :message="message" />
                <!-- Something the agent asked a person for: a card of its own, drawn from the need's live state, which outlives the turn. -->
                <ChatAskStub v-else-if="stubbed" :ask-key="askKey!" />
                <NeedCard v-else-if="message.need" :need-id="message.need.id" :snapshot="message.need" />
                <ChatNotice v-else :message="message" :tier="noticeTier" :arrivals="arrivals" :incident="incident" :band="band">
                    <!-- A plain-words reader gets the paperclip above instead, as on a chat's first message. -->
                    <template v-if="contextOnDivider && message.notes?.length" #context>
                        <ChatSystemPrompt :conversation-id="conversation.conversationId" :notes="message.notes" fresh />
                    </template>
                </ChatNotice>
            </template>
            <template v-else>
                <!-- Live marks the bubble currently receiving streamed text. -->
                <ChatTurnAsides
                    :thinking="message.thinking"
                    :tools="message.tools"
                    :live="live"
                    :merged="steps"
                    :time="band"
                    :span="stepsSpanOf([message], band.at)"
                />
                <ChatTodoList v-if="showsTodos" :todos="message.todos!" :live="live" :view="checklistView" />

                <!-- The read-aloud press sits in the bubble's bottom corner once the reply has stopped growing, on the line of the
                     fork mark that hangs in the gutter beside it (ChatForkCut), so the answer's own presses end it together. Not in
                     the gutter itself: this row paint-contains (.chat-message), and opting every answer out of that is what long
                     transcripts pay for. Shown on hover, as the fork mark is (dimmed on a phone, and lit while it reads). -->
                <ChatReply v-if="message.text" :parts="shielded.shown.value" @mouseover="shielded.onHover">
                    <ChatReadAloud
                        v-if="!live"
                        :text="message.text"
                        :read-key="message.id"
                        :conversation-id="conversation.conversationId"
                        class="absolute right-1 bottom-0 focus-visible:opacity-100 aria-pressed:opacity-100 group-hover/reply:opacity-100"
                        :class="mobile ? `opacity-40` : `opacity-0`"
                    />
                </ChatReply>
                <ChatPlacedNote v-if="message.placed" />

                <!-- A page the agent showed here, or a review's findings, drawn inline where its reply continues (ChatInlineBlocks). -->
                <ChatInlineBlocks v-if="message.page || message.review" :message="message" />

                <!-- The card this row holds, by its field (CARDS); every answer goes through the chat's one reply. While it waits in
                     the dock above the composer, a stub stands here for it. -->
                <ChatAskStub v-if="stubbed" :ask-key="askKey!" />
                <component :is="CARDS[card]" v-else-if="card" :message="message" :settling="settling" :reply="reply" />
            </template>
        </ChatRowFrame>
    </template>

    <!-- The notes of a message with a bubble, opened from the paperclip beside it: a row of its own, under the bubble and
         not part of what rolls up. Mounted while shut too, so find-in-page reaches a note. -->
    <div v-if="notes && bubbled" class="chat-message chat-notes-row chat-stack flex flex-col" :class="{ 'chat-doomed': doomed }">
        <ChatNotes v-model:open="notesOpen" :notes="notes" />
    </div>
</template>
