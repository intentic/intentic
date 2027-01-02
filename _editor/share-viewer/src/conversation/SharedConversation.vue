<script setup lang="ts">
import type { SharePayload } from "@intentic/sandbox-contract/events/transcript";
import { ui, useDevice } from "@intentic/ui";
import { formatDate } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import ChatJobRow from "@intentic/web/features/chat/transcript/ChatJobRow.vue";
import { jobOfRow, newsOnRow } from "@intentic/web/features/chat/transcript/jobPhase";
import NoticeReceipt from "@intentic/web/features/chat/transcript/notices/NoticeReceipt.vue";
import ChatShotViewer from "@intentic/web/features/chat/transcript/shots/ChatShotViewer.vue";
import ChatTurnShots from "@intentic/web/features/chat/transcript/shots/ChatTurnShots.vue";
import { useShotViewer } from "@intentic/web/features/chat/transcript/shots/useShotViewer";
import ChatStepGroup from "@intentic/web/features/chat/transcript/steps/ChatStepGroup.vue";
import { useStepGroups } from "@intentic/web/features/chat/transcript/steps/useStepGroups";
import { tellTimes } from "@intentic/web/features/chat/transcript/tellTimes";
import { keepInPlace, TRANSCRIPT_HOLD } from "@intentic/web/features/chat/transcript/useStickToBottom";
import { CHAT_SURFACE } from "@intentic/web/models/conversations/tools/chatToolSurface";
import { TOOL_CALLS_SHOWN } from "@intentic/web/models/conversations/tools/useToolCalls";
import { incidentsOf } from "@intentic/web/models/conversations/transcript/chatIncidents";
import { noticeLayoutOf } from "@intentic/web/models/conversations/transcript/noticeLayout";
import {
    type ChatMessage,
    type ChatTurn,
    checklistViewsOf,
    dayMarksOf,
    repeatedChecklistIds,
    turnsOf,
} from "@intentic/web/models/conversations/transcript/transcript";
import { computed, onBeforeUnmount, onMounted, provide, ref, useTemplateRef } from "vue";
import { readLink } from "../link";
import type { Sender } from "../session";
import ConversationMargin from "./ConversationMargin.vue";
import CopyMark from "./CopyMark.vue";
import type { ConversationHost } from "./host";
import { usePlaces } from "./places";
import ReaderActions from "./ReaderActions.vue";
import { recordOf } from "./record";
import { askedLine, askedTurns } from "./save/entries";
import { useSaving } from "./save/useSaving";
import SharedRow from "./SharedRow.vue";
import { useSharedShots } from "./sharedShots";

/* A SHARED CONVERSATION, DRAWN AS THE CHAT DRAWS IT: the same rows in the same column, laid out by the same rules
   (ChatPaneTurns.vue, paneTranscript.ts), with everything that needs a live chat left out. What a card or a row can reach
   beyond itself is the surface's to say (chatToolSurface.ts), and this one reaches nothing but the pictures the copy came
   with: no workspace, no shell, no link out. */

const { payload, host, bar, place, rails = false, sender, title, canReport = false } = defineProps<{
    payload: SharePayload;
    host: ConversationHost;
    // Where in the page's narrow bar the reader's own actions go; nowhere, and there are none.
    bar?: HTMLElement | undefined;
    // The message to open on, counted from 1.
    place?: number | undefined;
    // Draw the desktop left/right margin rails in place of the top bar.
    rails?: boolean;
    sender?: Sender | undefined;
    title?: string | undefined;
    canReport?: boolean;
}>();
const emit = defineEmits<{ report: [] }>();
const t = useT();
const { mobile } = useDevice();
const actions = useTemplateRef<InstanceType<typeof ReaderActions>>(`actions`);
const openDownload = (anchor: HTMLElement): void => {
    actions.value?.openTaking(anchor);
};

const rows = computed(() => recordOf(payload));
const turns = computed(() => turnsOf(rows.value));
const incidents = computed(() => incidentsOf(rows.value));
// Nothing here is still being written, and no wait still runs.
const notices = computed(() =>
    noticeLayoutOf(turns.value, { incidentFolded: incidents.value.folded, liveTurn: undefined, pending: () => false }),
);
const repeatedChecklists = computed(() => repeatedChecklistIds(rows.value));
const checklistViews = computed(() => checklistViewsOf(turns.value, repeatedChecklists.value));
const dayMarks = computed(() => dayMarksOf(turns.value));

// Whether the steps are drawn or folded to their bands. The reader has no account here to keep the choice for, so it is
// this visit's, and nothing is stored.
const stepsShown = ref(false);
provide(TOOL_CALLS_SHOWN, stepsShown);

// Rows not drawn where they stand: folded into the incident drawn after them, onto their turn's receipt or a fleet's card,
// or a checklist repeating the one above.
const unseen = (row: ChatMessage): boolean =>
    incidents.value.folded.has(row.id) || notices.value.folded.has(row.id) || repeatedChecklists.value.has(row.id);
const steps = useStepGroups({
    turns,
    cuts: ref(new Map()),
    doomed: ref(new Set<number>()),
    live: ref(undefined),
    unseen,
    jobs: ref(undefined),
    showToolCalls: stepsShown,
    conversationId: ref(``),
});
const stepGroups = steps.groups;
const drawnRows = (turn: ChatTurn): readonly ChatMessage[] => turn.messages.filter((row) => !unseen(row) && !stepGroups.value.folded.has(row.id));

const shots = useSharedShots(turns, stepsShown, host.pictures);
const viewer = useShotViewer(turns, shots.all, host.pictures);
provide(CHAT_SURFACE, {
    imageUrl: (path) => host.pictures.picture(path, `view`)?.url,
    viewPicture: (toolId, path) => void viewer.viewCall(toolId, path),
});

// A fold the reader presses opens and shuts with the press standing still, as in the chat.
const scroller = useTemplateRef<HTMLElement>(`scroller`);
provide(TRANSCRIPT_HOLD, (target, change) => keepInPlace(scroller.value, target, change));
const telling = tellTimes();

// What this is, over its first message: how much was said, when it was copied, and whether the agent's work came with it.
const everything = computed(() => payload.detail === `everything`);
const facts = computed(() => {
    const count = rows.value.filter((row) => row.role !== `notice` && row.text !== ``).length;
    return t(`viewer.conversation.subtitle`, { count, date: formatDate(payload.sharedAt) }, count);
});
const hasSteps = computed(() => rows.value.some((row) => (row.tools?.length ?? 0) > 0 || (row.thinking ?? ``) !== ``));
const held = computed(() => (everything.value ? t(`viewer.conversation.agentsWork`) : t(`viewer.conversation.messagesOnly`)));

// Each turn somebody opened, by its place: in the contents, in a link to it, and on its section.
const asked = computed(() => askedTurns(turns.value));
const placeOf = computed(() => new Map(asked.value.map((turn, index) => [turn.id, index + 1])));
const places = usePlaces(scroller);
// A link to another message of this conversation, opened in the tab that shows it, loads nothing anew.
const follow = (): void => {
    const link = readLink(window.location);
    if (link.ok && link.place !== undefined) {
        places.go(link.place);
    }
};
onMounted(() => {
    if (place !== undefined) {
        places.go(place);
    }
    window.addEventListener(`hashchange`, follow);
});
onBeforeUnmount(() => window.removeEventListener(`hashchange`, follow));

const saving = useSaving({ payload, host, turns, steps: stepsShown, facts: computed(() => `${facts.value} · ${held.value}`) });
const askedLines = computed(() => asked.value.map((turn) => askedLine(turn, host.pictures)));
const answered = (turn: ChatTurn): boolean => turn.messages.some((row) => row.role === `assistant` && row.text !== ``);
</script>

<template>
    <!-- The chat's own wide form, a page to itself as a chat in a window of its own is; on a phone, the chat as a phone has it. -->
    <div class="chat-panel absolute inset-0 flex flex-col bg-card" :class="{ 'chat-panel-wide': !mobile }">
        <ReaderActions
            v-if="bar || rails"
            ref="actions"
            v-model:steps="stepsShown"
            :bar="bar"
            :asked="askedLines"
            :here="places.here"
            :has-steps="hasSteps"
            :has-files="saving.hasFiles"
            :markdown="saving.markdown"
            :save="saving.save"
            @go="places.go"
        />
        <ConversationMargin
            v-if="rails"
            v-model:steps="stepsShown"
            :sender="sender"
            :title="title ?? payload.title"
            :facts="facts"
            :held="held"
            :asked="askedLines"
            :active="places.active.value"
            :has-steps="hasSteps"
            :can-report="canReport"
            ready
            :copied="actions?.copied"
            :making="actions?.making"
            :taking="actions?.taking"
            @go="places.go"
            @copy="actions?.copyAll($event)"
            @download="openDownload($event)"
            @report="emit(`report`)"
        />
        <div class="chat-pane @container relative flex min-h-0 min-w-0 flex-1 flex-col">
            <div ref="scroller" class="chat-scroller flex-1 overflow-x-hidden overflow-y-auto">
                <div class="chat-turns flex min-h-full flex-col pt-4 pb-16" :class="rails && `@min-[66rem]:pt-10`" v-on="telling">
                    <p
                        class="flex flex-wrap items-center justify-center gap-x-1.5 pb-2 text-center text-2xs text-subtle"
                        :class="rails && `@min-[66rem]:hidden`"
                    >
                        <span>{{ facts }}</span>
                        <span aria-hidden="true">·</span>
                        <span>{{ held }}</span>
                        <template v-if="hasSteps">
                            <!-- On a line of its own in a narrow column, where the facts fill theirs. -->
                            <span class="@max-[28rem]:basis-full" aria-hidden="true"><span class="@max-[28rem]:hidden">·</span></span>
                            <button type="button" :class="ui.textButton({ inline: true })" :aria-pressed="stepsShown" @click="stepsShown = !stepsShown">
                                {{ stepsShown ? t(`viewer.conversation.foldSteps`) : t(`viewer.conversation.showSteps`) }}
                            </button>
                        </template>
                    </p>
                    <div class="chat-stack flex flex-col">
                        <!-- One section per turn, so each prompt's sticky range ends where its own answer does. -->
                        <template v-for="(turn, index) in turns" :key="turn.id">
                            <div v-if="dayMarks.get(turn.id)" class="flex items-center justify-center pb-0.5 text-2xs text-subtle" :class="index > 0 && `pt-3`">
                                {{ dayMarks.get(turn.id) }}
                            </div>
                            <section class="chat-pin-host chat-stack chat-turn relative flex flex-col" :data-place="placeOf.get(turn.id)">
                                <div v-for="row in drawnRows(turn)" :key="row.id" class="chat-row contents">
                                    <!-- Runs of steps back to back stand as one band (stepGroups.ts). -->
                                    <ChatStepGroup
                                        v-if="stepGroups.heads.has(row.id)"
                                        :group="stepGroups.heads.get(row.id)!"
                                        :folds="steps.folds(stepGroups.heads.get(row.id)!)"
                                        :open="steps.isOpen(stepGroups.heads.get(row.id)!)"
                                        :time="steps.time(row.id)"
                                        @update:open="steps.setOpen(stepGroups.heads.get(row.id)!, $event)"
                                    >
                                        <template #default="{ inspect }">
                                            <template v-for="member in stepGroups.heads.get(row.id)!.members" :key="member.id">
                                                <ChatJobRow
                                                    v-if="jobOfRow(member)"
                                                    :job="jobOfRow(member)!"
                                                    :news="newsOnRow(member, notices.groups.get(member.id)?.rows)"
                                                    unfolded
                                                    @inspect="inspect"
                                                />
                                                <SharedRow v-else :message="member" :host="host" :steps="steps.memberSteps(stepGroups.heads.get(row.id)!)" />
                                            </template>
                                        </template>
                                    </ChatStepGroup>
                                    <SharedRow
                                        v-else
                                        :message="row"
                                        :host="host"
                                        :folded="row.id === turn.id ? turn.folded : undefined"
                                        :incident="incidents.drawn.get(row.id)"
                                        :notice-tier="notices.tiers.get(row.id)"
                                        :arrivals="notices.groups.get(row.id)?.rows"
                                        :checklist-view="checklistViews.get(row.id)"
                                        :steps="steps.tailSteps(row.id)"
                                        :band="steps.time(row.id)"
                                        :place="row.id === turn.id ? placeOf.get(turn.id) : undefined"
                                        @view-attached="viewer.view(shots.attached(turn, $event))"
                                    />
                                </div>
                                <!-- How the turn went, and what happened to its machinery behind the count. -->
                                <NoticeReceipt
                                    v-if="notices.receipts.has(turn.id)"
                                    :receipt="notices.receipts.get(turn.id)!"
                                    :live="false"
                                    :working="false"
                                    :incidents="incidents.drawn"
                                />
                                <!-- The pictures the turn's tools showed the agent, where its answer is read. -->
                                <ChatTurnShots
                                    v-if="shots.strip(turn).length > 0"
                                    :shots="shots.strip(turn)"
                                    :pictures="host.pictures"
                                    :revealed="viewer.revealed.value.has(turn.id)"
                                    @view="viewer.view"
                                    @reveal="viewer.reveal(turn.id, $event)"
                                />
                                <!-- Where the chat has its fork mark, hanging off the answer above it. -->
                                <div v-if="answered(turn)" class="chat-cut-row relative z-[6] -mt-1 h-0">
                                    <CopyMark
                                        icon="copy"
                                        :label="t(`viewer.save.copyAnswer`)"
                                        :text="() => saving.answer(turn)"
                                        lit="chat-fork-mark opacity-0"
                                        class="absolute right-[calc(-1*var(--chat-gutter))] bottom-0"
                                    />
                                </div>
                            </section>
                        </template>
                    </div>
                    <!-- Mounted only while open, so a page nobody looks through pictures on computes none of its filmstrip. -->
                    <ChatShotViewer
                        v-if="viewer.open.value"
                        v-model:open="viewer.open.value"
                        :shots="viewer.shots.value"
                        :start="viewer.start.value"
                        :source="host.pictures"
                        :prompts="viewer.prompts.value"
                    />
                </div>
            </div>
        </div>
    </div>
</template>
