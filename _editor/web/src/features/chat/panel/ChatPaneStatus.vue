<script setup lang="ts">
import { SPENT_UTILIZATION } from "@intentic/sandbox-contract/models/plan-pools";
import type { KeepWarmEnd } from "@intentic/sandbox-contract/schemas/keep-warm";
import { formatElapsed, formatTokens, Icon, ProgressRing, ResponsiveOverlay, type Tip, useDevice } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { formatClock } from "@intentic/ui/format";
import { computed, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import KeepWarmPanel from "../../../parts/fleet/KeepWarmPanel.vue";
import { contextPct } from "../../../models/agent-status/agentStatus-meta";
import { turnInFlight } from "../../../models/agent-status/agentStatus-standing";
import { cacheAlive, cacheCooling, keptWarm } from "../../../models/fleet/promptCache";
import { useAgents } from "../../../models/fleet/useAgents";
import { formatRemaining, formatReset, remainingFigure } from "../../../models/providers/usage/usageStatus";
import { accountHeadroom } from "../../../models/providers/capacity/heardRunOut";
import { balanceLabel, balanceLow, balanceTip, useKeyBalance } from "../../../models/conversations/accounts/keyBalance";
import { usePaneView } from "../../../models/conversations/panel/useChat-view";
import { readsAsContinuing } from "../../../models/conversations/run/turnRequest";
import { useTier } from "../../../client/sandbox/useTier";
import { useAudience } from "../../../app/useAudience";
import { here, page } from "../../../lib/routes/links";
import ChatComputerBadge from "../models/computer/ChatComputerBadge.vue";
import ChatJobsReadout from "./jobs/ChatJobsReadout.vue";
import CarriedPhoneDoor from "../../phones/CarriedPhoneDoor.vue";
import HomeDoor from "./pane/HomeDoor.vue";
import HomeMemory from "./pane/HomeMemory.vue";
import { useHomeMemory } from "../../../models/home/homeMemory";
import { homeConversation } from "../../../models/home/homeChat";
import UsageMeter from "../session/UsageMeter.vue";
import { useRailCarries } from "./capacity/railCarries";
import { useT } from "@intentic/ui/i18n";

// The pane's status bar: readouts under the composer, the one part of the footer outside the scroller — about the
// pane (context fill, subscription headroom, what send is waiting for), not the message being written. The left
// slot is the composer's own words (a refusal, a shortcut hint); everything right of it is measured off this
// pane's conversation and account.

const t = useT();

const { block, hint } = defineProps<{
    /** Why Send won't go, if it won't; owns the slot whenever set. */
    block?: string;
    /** What the composer would rather say when nothing is refusing. */
    hint: string;
}>();

const { isGuest, homeOnly, canShip } = useTier();
// A maker's strip keeps the one reading they can act on, how much of the allowance is left, said as that; the context
// window and the prompt cache's clock are a developer's instruments and stay off it.
const { maker } = useAudience();
const { contextUsage, provider, account, model, conversation } = usePaneView();
const { mobile, keyboardInset } = useDevice();
// Under the master view's own chat, the sandbox it talks to and the way inside it (pane/HomeDoor.vue). On a phone too, where
// it is the one way in that shows: there the strip takes a row for it. A home-only guest has no sandbox to enter.
const route = useRoute();
const homeDoor = computed(
    () => route.name === `home` && !homeOnly.value && homeConversation.value?.conversationId === conversation.value.conversationId,
);

// That guest has the phone it carries instead, whose rules are the one other page here that is about them.
const phoneDoor = computed(() => route.name === `home` && homeOnly.value);

// Per-conversation context-window fill: a ring that warns as the chat approaches auto-compaction.
const contextRing = computed(() => {
    const usage = contextUsage.value;
    const pct = contextPct(usage?.tokens, usage?.contextWindow);
    if (usage === undefined || pct === undefined) {
        return undefined;
    }
    const warn = pct >= 80;
    const tooltip: Tip = {
        title: t(`chat.chatPaneStatus.context`),
        tone: warn ? `warning` : undefined,
        rows: [
            { label: t(`chat.chatPaneStatus.contextUsed`), value: formatTokens(usage.tokens) },
            { label: t(`chat.chatPaneStatus.contextWindow`), value: formatTokens(usage.contextWindow) },
        ],
    };
    return { value: pct, label: `${pct}%`, warn, tooltip };
});

// The chat's own cache clock, between turns only: a running turn's requests refresh the cache faster than this could say.
const { agentById } = useAgents();
const card = computed(() => agentById(conversation.value.conversationId));
const settled = computed(() => card.value !== undefined && !turnInFlight(card.value));
// Only the cache's own countdown reads it: a hold said kept or gone cold says a time of day, read once.
const now = useNow(() => settled.value && card.value?.promptCache !== undefined && keptWarm(card.value) === undefined);
// Whether the next message would read the cache this countdown is about: the held session's, on the model its last turn
// ran. A pick that starts a fresh session (another provider, account or loop) or moves to another model re-reads the
// whole conversation uncached, so "Warm · 04:12" under it was a reason to hurry that no longer held. A chat with no
// session on record is not judged.
const cacheReused = computed(() => {
    const session = conversation.value.session.value;
    const sameSession =
        session === undefined ||
        readsAsContinuing(session, { agent: provider.value, account: account.value, harness: conversation.value.selection.harness.value });
    const ranOn = card.value?.model;
    // A home set to start fresh opens a new session whatever is picked (models/home/homeMemory.ts).
    return sameSession && card.value?.freshPending === undefined && (ranOn === undefined || ranOn === `` || ranOn === model.value);
});
// Why a hold stopped early, as the cold chip's headline; the full line, with the daemon's specifics, is in the panel a press opens.
const coldWhy = (reason: Exclude<KeepWarmEnd, `elapsed`>): string => {
    switch (reason) {
        case `allowance`:
            return t(`chat.chatPaneStatus.coldAllowance`);
        case `changed`:
            return t(`chat.chatPaneStatus.coldChanged`);
        case `cold`:
            return t(`chat.chatPaneStatus.coldCold`);
        case `failed`:
            return t(`chat.chatPaneStatus.coldFailed`);
    }
};
const cacheChip = computed((): { icon: `sun` | `moon` | `bolt`; text: string; hint: Tip; tone: string } | undefined => {
    const agent = card.value;
    if (agent === undefined || !settled.value) {
        return undefined;
    }
    const kept = keptWarm(agent);
    if (kept !== undefined) {
        const time = formatClock(kept.until);
        const rows = [{ label: t(`chat.chatPaneStatus.until`), value: time }];
        // Still drawn when the next message would not read it, since the hold is spending until it is stopped, and the
        // press on this chip is where it is stopped: toned and said, rather than shown as the reason to reply soon.
        return cacheReused.value
            ? {
                  icon: `sun`,
                  text: t(`chat.chatPaneStatus.cacheKept`, { time }),
                  hint: { title: t(`chat.chatPaneStatus.keptWarm`), rows },
                  tone: `text-link`,
              }
            : {
                  icon: `sun`,
                  text: t(`chat.chatPaneStatus.cacheKept`, { time }),
                  hint: { title: t(`chat.chatPaneStatus.keptWarm`), tone: `warning`, rows, note: t(`chat.chatPaneStatus.keptUnread`) },
                  tone: `text-warning`,
              };
    }
    const ended = agent.keepWarm?.ended;
    if (ended !== undefined && ended.reason !== `elapsed`) {
        return {
            icon: `moon`,
            text: t(`chat.chatPaneStatus.cacheCold`),
            hint: {
                title: coldWhy(ended.reason),
                tone: `warning`,
                rows: [{ label: t(`chat.chatPaneStatus.stoppedAt`), value: formatClock(ended.at) }],
            },
            tone: `text-warning`,
        };
    }
    const cache = agent.promptCache;
    if (cache === undefined || !cacheAlive(agent, now.value) || !cacheReused.value) {
        return undefined;
    }
    const countdown = formatElapsed((cache.at + cache.ttlMs - now.value) / 1000);
    return {
        icon: `bolt`,
        text: t(`chat.chatPaneStatus.cacheCountdown`, { countdown }),
        hint: {
            title: t(`chat.chatPaneStatus.promptCache`),
            rows: [{ label: t(`chat.chatPaneStatus.warmFor`), value: countdown }],
            note: t(`chat.chatPaneStatus.clickToExtend`),
        },
        tone: cacheCooling(agent, now.value)?.near === true ? `text-link` : ``,
    };
});
// A home's fill against the budget its fresh starts are measured by (pane/HomeMemory.vue), for every reader: where it
// shows, the context ring would be a second percentage, of another whole, beside it.
const { reading: homeMemory } = useHomeMemory(() => card.value);
const cacheOpen = ref(false);
const cacheTrigger = ref<HTMLElement>();

// The capacity rail beside a lone chat marks this account's row with every allowance and its reset, so the chip would be
// the same figure a second time on one screen: it steps aside there and stays everywhere the rail is not (docked, a
// split, a narrow window), where it is the one reading of the allowance this chat spends.
const railCarries = useRailCarries();

// Subscription headroom for this conversation's account, from the shared usage map; a small ring once there's a
// reading, draining and tinted as the binding pool is spent, keyed by account. Tracks the pool that gates this conversation's
// model specifically (its card lists all of them).
const usageChip = computed(() => {
    // The account the next turn runs on: a hand pick while it stands, else the one the daemon has the conversation on
    // (bindSession); a chat still on auto has none to show yet.
    const modelRef = model.value === `` ? undefined : { id: model.value };
    const headroom = accountHeadroom(provider.value, account.value, { model: modelRef });
    // No binding pool means nothing measured or everything reset; stays hidden rather than pinning a false "100% left".
    if (headroom?.binding === undefined || (account.value !== undefined && railCarries.value === `${provider.value}:${account.value}`)) {
        return undefined;
    }
    // Once a pool is effectively spent, its reset joins the visible label instead of waiting behind a hover.
    // Its own span, so a tight column drops it first and keeps the figure: the card a hover opens still says it.
    const reset =
        headroom.percent >= SPENT_UTILIZATION && headroom.binding.resetsAt !== undefined
            ? ` · ${t(`common.usageRing.resets`, { resetsAt: formatReset(headroom.binding.resetsAt) })}`
            : ``;
    const left = maker.value
        ? t(`chat.usageStatus.plain.percentLeft`, { percent: remainingFigure(headroom.percent, headroom.stale) })
        : formatRemaining(headroom.percent, headroom.stale);
    return { headroom, left, reset };
});

// What is left on the API key this chat runs on, where its vendor tells the key (models/conversations/accounts/keyBalance.ts): a key's
// counterpart of the headroom chip above, which a key never has. Read again as each turn ends, since every turn spends it.
const { balance: keyBalance, refetch: rereadBalance } = useKeyBalance(provider);
watch(
    () => conversation.value.turn.streaming.value,
    (streaming, was) => {
        if (was === true && !streaming) {
            rereadBalance();
        }
    },
);
const balanceChip = computed(() => {
    const balance = keyBalance.value;
    return balance === undefined ? undefined : { label: balanceLabel(balance), tip: balanceTip(provider.value, balance), low: balanceLow(balance) };
});
</script>

<template>
    <!-- The outer box keeps the strip in the composer's column, clear of the scroller's gutters and the side rail
         (`.chat-pane-status`, chat.css), and is the container the strip's breakpoints measure: the pane's own width counts
         the rail, so a column squeezed by it would never have shed a label. A query container is its own stacking
         context, so the lift over the composer's footer is this box's, not the row's. -->
    <div class="chat-pane-status @container" :class="{ 'relative z-20 -mt-2': !mobile }">
        <!-- Keep the composer above the mobile keyboard inset. On a desktop the row stands 8px up over the end of the composer's
         footer (ChatPane's `pb-5`), above it and with no ground of its own, so the composer's shadow fades out behind it. -->
        <div
            class="mx-auto flex w-full max-w-[calc(var(--chat-measure,48rem)+3rem)] items-center gap-2 px-3 text-2xs text-subtle"
            :class="{ 'pb-2': !mobile || block !== undefined || homeDoor }"
            :style="mobile && keyboardInset > 0 ? { paddingBottom: `${keyboardInset + 8}px` } : undefined"
        >
            <!-- No tool-calls switch here: on a narrow pane it was the one thing holding this strip a full row tall under the
             composer. It lives on the runs it governs (transcript/asides/ChatTurnAsides.vue) and in Settings → Appearance. -->
            <!-- The refusal owns this slot whenever set, since a tooltip alone never reaches touch; it displaces the keyboard hint. -->
            <span v-if="block !== undefined" class="flex min-w-0 flex-1 items-center gap-1 text-warning">
                <Icon name="exclamation-circle" class="shrink-0 text-2xs" />
                <span class="truncate">{{ block }}</span>
            </span>
            <span v-else-if="!mobile" class="@max-md:hidden min-w-0 flex-1 truncate">{{ hint }}</span>
            <HomeDoor v-if="homeDoor" :class="{ 'ml-auto': mobile && block === undefined }" />
            <CarriedPhoneDoor v-if="phoneDoor" :class="{ 'mb-2 ml-auto': mobile }" />
            <!-- ONE LINE, EVERY READOUT WHOLE. On a phone only the refusal stands here, and the strip takes no room without it:
             the readouts are the desktop's. Under a phone's composer each held a whole row for a glance nobody takes there,
             and each has its own place on the phone (running jobs on their transcript rows and the card, keeping the chat
             warm in the session menu, the allowance in Sandbox ▸ Usage). A home's memory has none yet: it starts fresh by
             itself there, and the two presses that empty it by hand are the desktop's. -->
            <div v-if="!mobile" class="ml-auto flex shrink-0 items-center gap-3 whitespace-nowrap">
                <!-- By the composer, for as long as the chat is with an agent on this computer itself (ChatComputerBadge). -->
                <ChatComputerBadge />
                <!-- What this chat left running past its turns; first, since it is the one readout here that ends on its own. -->
                <ChatJobsReadout />
                <!-- How long answering stays cheap, and the one press that keeps it so while the chat sits idle. -->
                <template v-if="cacheChip !== undefined && card !== undefined && !maker">
                    <button
                        ref="cacheTrigger"
                        type="button"
                        class="touch-target inline-flex items-center gap-1 transition-colors hover:text-content"
                        :class="cacheChip.tone"
                        :aria-expanded="cacheOpen"
                        v-tooltip.top="cacheChip.hint"
                        @click="cacheOpen = !cacheOpen"
                    >
                        <Icon :name="cacheChip.icon" class="text-2xs" />
                        <span class="tabular-nums @max-xs:hidden">{{ cacheChip.text }}</span>
                    </button>
                    <ResponsiveOverlay v-model="cacheOpen" :anchor="cacheTrigger" cross="end" :header="t(`agents.keepWarm.title`)" panel-class="w-80" padded>
                        <KeepWarmPanel :agent="card" @done="cacheOpen = false" />
                    </ResponsiveOverlay>
                </template>
                <HomeMemory v-if="homeMemory !== undefined && card !== undefined" :card="card" />
                <span v-else-if="contextRing && !maker" class="inline-flex items-center gap-1" v-tooltip.top="contextRing.tooltip">
                    <ProgressRing :value="contextRing.value" :class="contextRing.warn ? 'text-warning' : 'text-accent'" />
                    <span class="@max-xs:hidden">{{ contextRing.label }}</span>
                </span>
                <!-- The chip answers "am I about to get rate-limited": hover opens the pool-by-pool card, a click goes to the cost,
                 for a maintainer, who may open that page; anyone else reads the chip alone. -->
                <RouterLink
                    v-if="usageChip && canShip"
                    :to="here(page.sandboxSettings(`usage`))"
                    class="touch-target inline-flex cursor-pointer items-center transition-colors hover:text-content"
                >
                    <UsageMeter :headroom="usageChip.headroom"
                        ><span class="@max-xs:hidden"
                            >{{ usageChip.left }}<span class="@max-sm:hidden">{{ usageChip.reset }}</span></span
                        ></UsageMeter
                    >
                </RouterLink>
                <UsageMeter v-else-if="usageChip && !isGuest" :headroom="usageChip.headroom"
                    ><span class="@max-xs:hidden"
                        >{{ usageChip.left }}<span class="@max-sm:hidden">{{ usageChip.reset }}</span></span
                    ></UsageMeter
                >
                <!-- An API key's credit, where its vendor says: the same question as the ring, "how long can I keep going", in money. -->
                <span
                    v-if="balanceChip && !isGuest"
                    class="inline-flex items-center gap-1"
                    :class="{ 'text-warning': balanceChip.low }"
                    v-tooltip.top="balanceChip.tip"
                >
                    <Icon name="credit-card" class="text-2xs" />
                    <span class="tabular-nums @max-xs:hidden">{{ balanceChip.label }}</span>
                </span>
            </div>
        </div>
    </div>
</template>
