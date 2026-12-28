<script setup lang="ts">
import { providerHas } from "@intentic/sandbox-contract/models/providers/provider-traits";
import { MANAGED_RULE_IDS } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { Icon, SearchBar, ui } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { formatUntil } from "@intentic/ui/time";
import { computed, nextTick, ref } from "vue";
import { agentDisplayTitle, agentStatusMeta } from "../../../../models/agent-status/agentStatus-meta";
import { useAgents } from "../../../../models/fleet/useAgents";
import { pressAutoLand } from "../../../../models/fleet/presses/autoLandPress";
import { autoVersionRule, landsByDefault } from "../../../../models/sandbox/environment/rules";
import { useRules } from "../../../../models/sandbox/environment/useRules";
import { useTier } from "../../../../client/sandbox/useTier";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { type LandsHow, waitTargets } from "./waitTargets";
import { resetChoices, resetSendAt } from "../../../../models/conversations/drafts/resetChoices";
import type { SendLater } from "../../../../models/conversations/drafts/sendLater";
import { usageStatusFor } from "../../../../models/providers/usage/usageStatus";
import LaterTimePicker from "./LaterTimePicker.vue";
import LaterTimes from "./LaterTimes.vue";
import { addDays, dayOf } from "./laterCalendar";

/* When a message goes, when not now. TIMES FIRST (LaterTimes): the field, the times around each reset of the
   allowance the message spends, and the hours. A day further off is one row below and a view of its own (LaterTimePicker); waiting for another agent's
   work to land is the other row, and a view of its own too, so a long fleet never pushes the times off the panel. The same
   panel is the send's caret in the composer (a pick there is the send), books a held message (ChatHeldMessages), re-times a
   booked one (ChatHeldBooking) and sets when a held turn goes again (HeldTurnTimePanel), so all four read the same
   choices the same way. A pick is emitted and the host
   closes the panel; the one press that changes something else (letting the awaited agent land by itself) stays here. It
   never offers to send now (2026-12-27, the owner). */

const t = useT();

const props = defineProps<{
    conversation: Conversation;
    // What is picked now, marked in the lists.
    picked?: SendLater | undefined;
    // The reset (ms) a held turn waits out: always a row, whatever the account's reading says, and the hours start after it (HeldTurnTimePanel).
    heldUntil?: number | undefined;
    // Open on the picker for a day of the reader's own rather than the times: "Another day or time" in the quick pick.
    custom?: boolean;
}>();
const emit = defineEmits<{ pick: [later: SendLater] }>();

const HOUR = 3_600_000;

const { fleet, agentById } = useAgents();
const now = useNow(true, 60_000);
const resets = computed(() => {
    const { provider, model, payer, servingState } = props.conversation.selection;
    const id = model.value;
    return resetChoices(
        { usage: usageStatusFor(provider.value, payer.value, id === `` ? undefined : { id }), state: servingState.value, model: id, heldUntil: props.heldUntil },
        now.value,
    );
});

// A chat on a Claude sign-in stays cached for an hour after its last request, unless its card says less (a spawned one's
// five minutes). A new day in between leaves it warm: the CLI adds the new date after what is cached rather than rewriting
// it (all 16 turns on record that opened past midnight within the hour read their whole cache, 2026-12-28), so `rollsAt`
// is not asked here. No other provider publishes how long it keeps one, so nothing is promised there.
const staysWarm = computed(
    () =>
        providerHas(props.conversation.selection.provider.value, `firstPartyAnthropic`) &&
        (agentById(props.conversation.conversationId)?.promptCache?.ttlMs ?? HOUR) >= HOUR,
);

// Which part of the panel shows: the times, the picker for a time of the reader's own, or the agents to wait for.
type View = `times` | `picker` | `agents`;
const view = ref<View>(props.custom === true ? `picker` : `times`);
const picker = ref<InstanceType<typeof LaterTimePicker>>();
defineExpose({ keepSheetPick: () => picker.value?.keepSheetPick() });
const pickerRow = ref<HTMLButtonElement>();
const agentsRow = ref<HTMLButtonElement>();
const backToTimes = async (from: Exclude<View, `times`>): Promise<void> => {
    view.value = `times`;
    await nextTick();
    (from === `picker` ? pickerRow : agentsRow).value?.focus({ preventScroll: true });
};

const { byId, upsert, settings } = useRules();
const { canShip } = useTier();
const sandboxLands = computed(() => landsByDefault(settings.value?.rules ?? []));
const targets = computed(() => waitTargets(fleet.value, props.conversation.conversationId, sandboxLands.value));

// A long fleet gets a filter; a short one is read at a glance.
const FILTER_FROM = 7;
const filter = ref(``);
const shown = computed(() => {
    const needle = filter.value.trim().toLowerCase();
    return needle === `` ? targets.value : targets.value.filter(({ agent }) => agentDisplayTitle(agent).toLowerCase().includes(needle));
});

const landsWords = (lands: LandsHow): string => {
    switch (lands) {
        case `itself`:
            return t(`chat.sendLater.landsByItself`);
        case `you`:
            return t(`chat.sendLater.waitsForYou`);
        default:
            return t(`chat.sendLater.inWorkspace`);
    }
};

// A booking on an agent's turn (a review booked on its work, freshSession.ts) is not this menu's "after it lands" row.
const pickedAfter = computed(() => (props.picked?.kind === `after` && props.picked.turn !== true ? props.picked.conversationId : undefined));
const pickedAt = computed(() => (props.picked?.kind === `at` ? props.picked.at : undefined));
// A picked day past tomorrow that no reset names: only the picker shows it, so its row says it.
const pickedDay = computed(() => {
    const at = pickedAt.value;
    return at !== undefined && dayOf(at) > addDays(dayOf(now.value), 1) && resetSendAt(resets.value, at) === undefined ? at : undefined;
});
const pickedAgentTitle = computed(() => {
    const id = pickedAfter.value;
    const match = id === undefined ? undefined : targets.value.find(({ agent }) => agent.id === id);
    return match === undefined ? undefined : agentDisplayTitle(match.agent);
});

// An isolated agent starts from the last commit, so work another agent landed reaches it only once committed: said
// where the choice is made, with the one press that makes every land a commit, for a reader who may make it.
const uncommitted = computed(() => props.conversation.isolated.value && byId(MANAGED_RULE_IDS.version)?.enabled !== true);
</script>

<template>
    <div class="flex max-h-[32rem] flex-col overflow-y-auto p-1">
        <LaterTimePicker
            ref="picker"
            v-if="view === `picker`"
            :now="now"
            :initial="pickedAt"
            @commit="emit(`pick`, { kind: `at`, at: $event })"
            @back="backToTimes(`picker`)"
        />

        <!-- The agents a message can wait for, behind their row so the times keep the top of the panel. -->
        <div v-else-if="view === `agents`" class="flex flex-col" @keydown.esc.stop.prevent="backToTimes(`agents`)">
            <div class="flex items-center gap-1 px-1 pt-0.5 pb-1">
                <button
                    type="button"
                    class="composer-ghost h-7 w-7 shrink-0 max-md:h-10 max-md:w-10"
                    v-tooltip.top="t(`ui.action.back`)"
                    :aria-label="t(`ui.action.back`)"
                    @click="backToTimes(`agents`)"
                >
                    <Icon name="chevron-left" class="text-xs" />
                </button>
                <p class="flex min-w-0 flex-col text-2xs">
                    <span class="truncate font-medium text-content">{{ t(`chat.sendLater.afterAgent`) }}</span>
                    <span class="truncate text-subtle">{{ t(`chat.sendLater.afterAgentNote`) }}</span>
                </p>
            </div>
            <SearchBar
                v-if="targets.length >= FILTER_FROM"
                v-model="filter"
                variant="field"
                dense
                clearable
                :placeholder="t(`chat.sendLater.filter`)"
                :aria-label="t(`chat.sendLater.filter`)"
                class="mx-2.5 mb-1"
            />
            <p v-if="targets.length === 0" class="px-2.5 py-1.5 text-2xs text-subtle">{{ t(`chat.sendLater.noAgents`) }}</p>
            <div
                v-for="{ agent, lands } in shown"
                :key="agent.id"
                class="ui-row-select flex cursor-pointer items-start gap-2 rounded-lg px-2.5 py-1.5 max-md:py-3 text-sm md:text-xs"
                :class="{ 'ui-row-select-on': pickedAfter === agent.id }"
                role="button"
                tabindex="0"
                @click="emit(`pick`, { kind: `after`, conversationId: agent.id })"
                @keydown.enter.prevent="emit(`pick`, { kind: `after`, conversationId: agent.id })"
            >
                <Icon
                    :name="agentStatusMeta(agent.status).icon"
                    :spin="agentStatusMeta(agent.status).spin"
                    class="shrink-0 text-xs"
                    :class="agentStatusMeta(agent.status).class"
                />
                <span class="flex min-w-0 flex-1 flex-col">
                    <span data-select-title class="truncate text-sm text-content md:text-xs">{{ agentDisplayTitle(agent) }}</span>
                    <span class="truncate text-2xs text-subtle">{{ agentStatusMeta(agent.status).label }} · {{ landsWords(lands) }}</span>
                </span>
                <!-- Work that waits for a land would hold this message as long: the press that lets it land by itself is offered right on its row. -->
                <button
                    v-if="lands === `you` && canShip"
                    type="button"
                    class="composer-ghost h-6 shrink-0 gap-1 self-center px-2 text-2xs font-medium max-md:h-9"
                    v-tooltip.top="{ title: t(`chat.sendLater.alsoLandIt`), note: t(`chat.sendLater.alsoLandItNote`) }"
                    :aria-label="t(`chat.sendLater.alsoLandIt`)"
                    @click.stop="pressAutoLand(agent.id, sandboxLands ? null : true, true)"
                    @keydown.enter.stop
                >
                    <Icon name="download" class="text-2xs text-link" />{{ t(`chat.sendLater.autoLand`) }}
                </button>
                <Icon v-if="pickedAfter === agent.id" name="check" class="shrink-0 text-2xs text-accent" aria-hidden="true" />
            </div>
            <p v-if="targets.length > 0 && uncommitted" class="flex flex-col items-start gap-1 px-2.5 py-1.5 text-2xs text-subtle">
                <span>{{ t(`chat.sendLater.uncommitted`) }}</span>
                <button v-if="canShip" type="button" :class="ui.textButton({ tone: `quiet` })" @click="upsert(autoVersionRule())">
                    {{ t(`chat.sendLater.saveVersions`) }}
                </button>
            </p>
        </div>

        <template v-else>
            <LaterTimes :now="now" :picked="pickedAt" :resets="resets" :stays-warm="staysWarm" :from="heldUntil" @pick="emit(`pick`, $event)" />

            <div class="mx-2.5 my-1 border-t border-line" aria-hidden="true" />
            <!-- A day of its own: the picker, in the panel's place. Says the time while one is picked. -->
            <button
                ref="pickerRow"
                type="button"
                class="ui-row-select flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left max-md:py-3"
                :class="{ 'ui-row-select-on': pickedDay !== undefined }"
                @click="view = `picker`"
            >
                <Icon name="calendar" data-select-glyph class="shrink-0 text-xs text-subtle" />
                <span data-select-title class="truncate text-sm text-content md:text-xs">{{ t(`chat.sendLater.pickTime`) }}</span>
                <span v-if="pickedDay !== undefined" class="ml-auto shrink-0 text-2xs text-subtle tabular-nums">{{ formatUntil(pickedDay, now) }}</span>
                <Icon name="chevron-right" class="shrink-0 text-2xs text-subtle" :class="{ 'ml-auto': pickedDay === undefined }" aria-hidden="true" />
            </button>
            <!-- Work that builds on another agent's: the agents, in the panel's place. Names the one picked. -->
            <button
                ref="agentsRow"
                type="button"
                class="ui-row-select flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left max-md:py-3"
                :class="{ 'ui-row-select-on': pickedAfter !== undefined }"
                @click="view = `agents`"
            >
                <Icon name="link" data-select-glyph class="shrink-0 text-xs text-subtle" />
                <span data-select-title class="truncate text-sm text-content md:text-xs">{{ t(`chat.sendLater.afterAgent`) }}</span>
                <span class="ml-auto max-w-28 shrink-0 truncate text-2xs text-subtle">{{
                    pickedAgentTitle ?? (targets.length > 0 ? targets.length : ``)
                }}</span>
                <Icon name="chevron-right" class="shrink-0 text-2xs text-subtle" aria-hidden="true" />
            </button>
        </template>
    </div>
</template>
