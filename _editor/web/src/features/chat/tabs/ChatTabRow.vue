<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import CardStamps from "../../../parts/fleet/CardStamps.vue";
import AutoApproveMark from "../../../parts/fleet/AutoApproveMark.vue";
import { autoApproveWorn } from "../../../parts/fleet/autoApproveWorn";
import ChildCount from "../../../parts/fleet/ChildCount.vue";
import { boxNameOf } from "../../../models/fleet/fleetScope";
import { editsRefusal } from "../../../models/agent-status/agentStatus-attention";
import { keptSeparate } from "../../../models/agent-status/agentStatus-meta";
import { turnInFlight } from "../../../models/agent-status/agentStatus-standing";
import { answeredAt } from "../../../models/agent-status/answeredAt";
import { settingsChip, useSettingsRefusal } from "../../../models/conversations/review/settingsRefusal";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import OriginMark from "../../../parts/fleet/OriginMark.vue";
import RailCard from "./RailCard.vue";
import UnsentMark from "../../../components/UnsentMark.vue";
import WorkflowMark from "../../../components/WorkflowMark.vue";
import PresenceAvatars from "../../../workbench/presence/PresenceAvatars.vue";
import { viewersOfSession } from "../../../workbench/presence/usePresence";
import { draftPreview } from "../../../models/conversations/drafts/draftPreview";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { computed } from "vue";
import { type CardView, modelOrProvider } from "./cardView";
import { isArchived, originOf, tabLabel, twinTitles } from "./tabs";
import { useAuth } from "../../../client/auth/useAuth";
import { useTier } from "../../../client/sandbox/useTier";
import { landFromMenu } from "../../../models/fleet/presses/landPress";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { titleWords } from "../../../models/agent-status/titleWords";

// One open chat as the rail draws it. A component rather than a block of ChatTabList's template because the card is
// named by its own composer while nothing else has named it (tabLabel → draftPreview): read from the list, that one
// draft would put the whole lane's render — every other card's vnodes, and the lane's own header and Clear — on every
// keystroke, since a slot's reactive reads belong to the component that invokes it. Read here, a keystroke redraws
// the row it was typed into.

const t = useT();
// A guest was handed one assistant, so its rail row names the conversation, not the model.
const { isGuest, canShip } = useTier();
const { user } = useAuth();
const words = useVocabulary();
const modelShown = computed(() => !isGuest.value);
const autoApprove = computed(() => autoApproveWorn(props.agent?.autoApprove));

const props = defineProps<{
    conversation: Conversation;
    // The roster's entry for this chat, absent for one it hasn't filed (archived, unregistered, another window's).
    agent?: FleetAgent;
    // Everything derived, built once per pass by the list and held while its fields are value-equal (cardView.ts).
    view: CardView;
    needle?: string;
    // True when this chat is the focused one or holds a column.
    selected: boolean;
    // True when this chat is the focused one: only its card sweeps the selection's blade (RailCard.still).
    focused: boolean;
    // True for a row in the Attention lane: the card's left-edge bar.
    attention: boolean;
    // Whether the × is offered at all; the last open chat keeps no close affordance.
    closable: boolean;
}>();

// Held, so a render of this row that moves neither its title nor its card leaves RailCard alone.
const shortTitle = computed(() => titleWords(props.agent, tabLabel(props.conversation), user.value?.email));

// Another open chat has this one's title (the same prompt, sent again on another provider): the facts line then names
// the model or at least the provider, which a chat with no model recorded would otherwise leave out.
const twin = computed(() => props.conversation.title.value !== null && twinTitles().has(props.conversation.title.value));
const twinFact = computed(() => (twin.value && props.view.model === undefined ? modelOrProvider({ conversation: props.conversation, agent: props.agent }) : undefined));

// No rename on a double-click: it is two clicks, which open the chat as a board card's do, and a title turning into a
// field under a reader who only wanted the chat open was a surprise. Rename is F2, the header's pencil and the menu.
const emit = defineEmits<{
    select: [event: MouseEvent];
    menu: [event: Event];
    hover: [event: MouseEvent];
    leave: [];
    close: [];
    middleClose: [];
}>();

// A land refused only by files a Sandbox page wrote says so, as its board card does ("Unsaved settings", not "Your edits"):
// the pages behind it are read only while the refusal is the reader's own, which is the one chip they rename.
const settingsPages = useSettingsRefusal(
    () => ({ id: props.agent?.id ?? props.conversation.conversationId, sandboxId: props.agent?.sandboxId }),
    () => props.agent !== undefined && props.agent.archivedAt === undefined && editsRefusal(props.agent),
);
const chip = computed(() => (props.agent === undefined ? props.view.chip : settingsChip(props.view.chip, props.agent, settingsPages.value)));

// The unsent mark's words, read by the mark itself (UnsentMark): read here, in the #meta slot RailCard invokes, every
// keystroke redrew the card and all it carries, which is the rail around the draft that chat-typing's budget keeps still.
const unsentWords = (): string | undefined => draftPreview(props.conversation.draft.value);

// The board card's Land now, on the row of a chat whose work waits on its branch, so landing it needs no trip into the chat
// or to the board. A maintainer's press on this sandbox's own card, as the row's menu offers it (agentMenu.landRows); while
// the land runs the card reads `landing`, which takes the press away until it answers. A refusal is a toast (landFromMenu).
const landable = computed(
    () =>
        canShip.value &&
        props.agent !== undefined &&
        props.agent.status === `ready` &&
        !keptSeparate(props.agent) &&
        props.agent.archivedAt === undefined &&
        props.conversation.box.value === undefined,
);
const landRow = (event: Event): void => {
    event.stopPropagation();
    if (props.agent !== undefined) {
        void landFromMenu(props.agent, `land`);
    }
};

// Its age, while no turn runs: a running row ends on its turn's clock instead (RailCard's `since`).
const settledAt = computed(() =>
    props.agent !== undefined && !turnInFlight(props.agent) && props.agent.updatedAt > 0 ? answeredAt(props.agent) : undefined,
);

// The × sits inside the card's click target; stop propagation or the press also selects the row.
const closeRow = (event: Event): void => {
    event.stopPropagation();
    emit(`close`);
};
</script>

<template>
    <RailCard
        :data-chat-tab="props.conversation.conversationId"
        :title="tabLabel(props.conversation)"
        :words="shortTitle"
        :needle="props.needle"
        :lead="props.view.lead"
        :chip="chip"
        :since="props.view.since"
        :at="settledAt"
        :selected="props.selected"
        :still="!props.focused"
        :peek="props.conversation.peek.value"
        :attention="props.attention"
        v-middleclick="() => emit('middleClose')"
        @click="emit('select', $event)"
        @contextmenu.prevent.stop="emit('menu', $event)"
        @mouseenter="emit('hover', $event)"
        @mouseleave="emit('leave')"
    >
        <template #trailing>
            <PresenceAvatars
                v-if="props.conversation.session.value !== undefined"
                :members="viewersOfSession(props.conversation.session.value!.id)"
                :label="t(`chat.words.inChat`)"
            />
            <!-- Always drawn while the work waits, unlike the ×: a press found only by hovering is the one a reader misses. -->
            <span
                v-if="landable"
                role="button"
                :aria-label="words.land"
                v-tooltip.top="words.land"
                class="-my-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted transition hover:bg-overlay hover:text-success"
                data-row-land
                @click="landRow"
            >
                <Icon name="check" class="text-2xs" />
            </span>
            <!-- The × is a hit target around an 11px glyph; a miss lands on the card and re-selects it. -->
            <span
                v-if="props.closable"
                role="button"
                :aria-label="t(`chat.words.closeChat`)"
                class="-my-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted opacity-0 transition hover:bg-overlay hover:text-content focus-visible:opacity-100 group-hover:opacity-100"
                @click="closeRow"
            >
                <Icon name="times" class="text-2xs" />
            </span>
        </template>
        <!-- The board card's corner (AgentCard), in its order: words waiting in the composer as a pencil, then the stamps (three
             fit before the rest fold). -->
        <template v-if="props.conversation.unsent.value || props.view.stamps.length > 0 || autoApprove" #corner>
            <span class="flex h-4 shrink-0 items-center gap-2 text-sm" data-corner>
                <UnsentMark v-if="props.conversation.unsent.value" :preview="unsentWords" :at="props.conversation.draftAt.value" />
                <AutoApproveMark v-if="autoApprove" :mark="autoApprove" />
                <CardStamps v-if="props.view.stamps.length > 0" :stamps="props.view.stamps" :agent="props.agent" :max="3" />
            </span>
        </template>
        <!-- Marks, not lines, all on the title's row: where it came from, the model (twins only), its children, where its work
             went. Why it needs you is the card's corner (see `chipOf`), where the board puts it too; its age or running time
             ends the row (RailCard's `at` and `since`). -->
        <template v-if="props.view.meta || twinFact !== undefined" #meta>
            <!-- One glyph, no countdown: the rail says which chat is about to stop being cheap to answer, the board says for how long. -->
            <Icon
                v-if="props.view.warm !== undefined"
                :name="props.view.warm.icon"
                class="shrink-0 text-2xs"
                :class="props.view.warm.cold ? 'text-warning' : 'text-link'"
                v-tooltip.top="props.view.warm.hint"
            />
            <Icon
                v-else-if="props.view.cooling !== undefined"
                name="bolt"
                class="shrink-0 text-2xs"
                :class="props.view.cooling.near ? 'text-link' : 'text-muted'"
                v-tooltip.top="props.view.cooling.hint"
            />
            <!-- Provenance marks (external origin, workflow), same as the board's OriginMark in the card body. -->
            <OriginMark :origin="originOf(props.conversation)" compact />
            <WorkflowMark :workflow="props.agent?.workflow" compact />
            <!-- Chats in another sandbox identify that sandbox in metadata. -->
            <span
                v-if="props.conversation.box.value !== undefined"
                v-tooltip.top="{
                    title: t(`chat.chatTabList.otherSandbox`),
                    rows: [{ label: t(`chat.chatTabList.sandbox`), value: boxNameOf.get(props.conversation.box.value!) ?? `` }],
                }"
                class="flex shrink-0 items-center"
                :aria-label="
                    t(`chat.chatTabList.runsIn`, {
                        sandbox: boxNameOf.get(props.conversation.box.value!) ?? t(`chat.chatTabList.anotherSandbox`),
                    })
                "
            >
                <Icon name="boxes" class="text-2xs text-subtle" />
            </span>
            <span v-if="isArchived(props.conversation)" class="flex shrink-0 items-center" :aria-label="t(`shared.archived`)">
                <Icon name="archive" class="text-2xs text-subtle" />
            </span>
            <!-- Spend, diff and turn count are deliberately absent here; they live on the board and Usage tab. -->
            <!-- The model only where it tells two rows apart (the same prompt sent again on another model): on every row it was
                 one word repeated down the switcher, read by nobody, since the chat a reader is looking for is named by its title. -->
            <span v-if="twin && props.view.model !== undefined && modelShown" class="max-w-24 truncate">{{ props.view.model }}</span>
            <span v-else-if="twinFact !== undefined && modelShown" class="max-w-24 truncate">{{ twinFact }}</span>
            <!-- After the model and before the time, as on its board card. The list opens under this card only while it is on screen (ChildRows). -->
            <ChildCount v-if="props.agent !== undefined" :agent="props.agent" />
            <!-- Where its last turn's work went besides its branch, the board card's line as its glyph: the worst of it in the
                 tint and the words, every place in the hover. A line of its own doubled the row for a fact read on demand. -->
            <span
                v-if="props.view.reach !== undefined"
                class="flex shrink-0 items-center"
                :class="props.view.reach.tone === `warning` ? 'text-warning' : 'text-muted'"
                :aria-label="props.view.reach.text"
                data-reach
                v-tooltip.top.lines="props.view.reach.detail"
            >
                <Icon :name="props.view.reach.tone === `warning` ? `exclamation-triangle` : `cloud-upload`" class="text-2xs" />
            </span>
        </template>
    </RailCard>
</template>
