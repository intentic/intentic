<script setup lang="ts">
import { keyCap } from "@intentic/ui/keys";
import { HANDOFF_CARRY_UNDER, type HandoffMode } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { isTurnBreak, type TurnBreak, type TurnBreakPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import type { LimitResetClaim } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { Button, formatTokens, Icon, type IconName, ResponsiveOverlay, type Tip, type TooltipValue, useDevice } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { computed, ref, watch } from "vue";
import { useAgents } from "../../../models/fleet/useAgents";
import SandboxOutdatedNotice from "../../../parts/sandbox/SandboxOutdatedNotice.vue";
import { sendBlockLine, sendBlockOf, sendBlockTitle } from "../../../models/providers/sendAvailability";
import { accountsOutdated } from "../../../models/providers/accountsOutdated";
import { modelLabelFor, modelOptionsFor } from "../../../models/providers/providerCatalog";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { providerSpec } from "@intentic/sandbox-contract/models/provider-specs";
import { shortModelLabel } from "@intentic/sandbox-contract/models/model-label";
import { fallbackAccount, fallbackLabel, heldOffer } from "../session/limitFallback";
import { askLimitReset, claimAndContinue, limitResetFor, limitResetKey, limitResetNote, limitResetRun } from "../session/limitReset";
import { type ContinueOptions, handoffPicked, memoryKilled, pickUpNext, pickUpStatus, pressCost, waitsForPress } from "../../../models/conversations/endings/pickUp";
import { pressWayOf } from "../../../models/conversations/endings/pressWay";
import type { ReopenPress } from "../composer/composerIntent";
import { handoffLine } from "../../../models/conversations/endings/handoffChoice";
import { agentDisplayTitle } from "../../../models/agent-status/agentStatus-meta";
import { bookedClock, laterLabel } from "../../../models/conversations/drafts/sendLater";
import HeldTurnTimePanel from "./endings/HeldTurnTimePanel.vue";
import { useHeldTurnTime } from "./endings/heldTurnTime";
import HandoffQuestion from "./HandoffQuestion.vue";
import TurnBreakQuestion from "./TurnBreakQuestion.vue";
import { usePaneView } from "../../../models/conversations/panel/useChat-view";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useOperation } from "../../../workbench/operations/operations";
import { useT } from "@intentic/ui/i18n";
import { RouterLink } from "vue-router";
import ChatChooseModelButton from "../models/ChatChooseModelButton.vue";
import ChatDockLine from "../dock/ChatDockLine.vue";
import { useAccessWall } from "../../../models/conversations/endings/accessWall";
import { modelsHref } from "../../../lib/routes/modelsPath";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { useTier } from "../../../client/sandbox/useTier";

// One card for every ending that leaves work behind a live session (a dead turn, an outage, a spent allowance), and it
// asks exactly one question: what happens next. Three lines, in the order a reader needs them — what happened, what
// will happen and when, and the press that skips the waiting.
//
// The answers are mutually exclusive on purpose. Before this, four independent switches could be armed at once over
// the same event, each with its own off button and its own clock, and a chat could show two cards counting down to the
// same instant in two different formats. One question with one answer cannot do that.

const t = useT();

const props = defineProps<{
    /** The pane's reading of the pick-up: whether to say anything, and whether a press would get through now. */
    visible: boolean;
    ready: boolean;
    /** Whether Enter on the empty box presses this card's Continue, so its hover names the key only then. */
    enterContinues?: boolean;
    /**
     * When the account the press runs on reopens (ms), while it reads spent with that still ahead: the wall in the way
     * now, whatever stopped the turn. Nothing goes on before it, so the card says it; continuing then is the composer's.
     */
    spentUntil?: number | undefined;
    /** How the turn goes on at that reopen (composerSend's atReopen): a booked continuation, or the limit answer. */
    atReopen?: ReopenPress | `armed` | undefined;
    /** Whether this chat's next send may be booked for a time, so a held turn's may too (ChatPane's laterOffered). */
    times?: boolean;
}>();
// The press, and whether it keeps the provider session across an account change (the menu's carrying variant).
// `continued` is no press: the reset below has continued the turn itself, and the pane only follows it.
const emit = defineEmits<{ (event: "continue", options?: ContinueOptions): void; (event: "continued"): void }>();

const paneView = usePaneView();
const { conversation, connected, servingState, pickUp, provider, model, account, accounts, servingAccount, selectModel, chooseHandoff, waiting, continueTurn, continueOn, pressed } = paneView;
// A Continue on its way, or held until the sandbox answers.
const continuing = computed(() => conversation.value.turn.continuing.value || conversation.value.held.standing.value);
const { reachable } = useSandbox();
const { mobile } = useDevice();
const { agentById } = useAgents();

// The clock runs only while something on screen counts down: a reset, a breaker's next try, a booked rung, the account's
// reopen.
const counting = computed(
    () =>
        props.visible &&
        pickUp.value !== undefined &&
        (pickUp.value.readyAt !== undefined || pickUp.value.nextAt !== undefined || pickUp.value.coolUntil !== undefined || props.spentUntil !== undefined),
);
const now = useNow(() => counting.value);

const ending = computed(() => pickUp.value?.reason);
const accountBlock = computed(() => sendBlockOf(servingState.value));

// No account of this conversation's provider can serve it (accessWall.ts), whatever else ended the turn: the card then
// stands for that, with or without a pick-up. Its fix is the one bright press (connect another account, or a model of
// another provider where one is connected), and trying the account again is a quiet one: a provider that still has it off
// refuses the message, which costs nothing, and it is held again. A bright Continue there sent the message back into the
// same refusal (2026-10-28).
const accessWall = useAccessWall();
const shown = computed(() => props.visible || accessWall.value !== undefined);
// The provider as its accounts are named ("Claude", not the loop's "Claude Code"): it is an account of it that is missing.
const wallProvider = computed(() => {
    const refusedBy = accessWall.value?.provider;
    return refusedBy === undefined ? `` : (providerSpec(refusedBy)?.accountLabel ?? providerLabel(refusedBy));
});
const wallStatus = computed(() => {
    const standing = accessWall.value;
    if (standing === undefined) {
        return undefined;
    }
    return standing.account === undefined
        ? t(`chat.accessWall.statusUnnamed`, { provider: wallProvider.value })
        : t(`chat.accessWall.status`, { account: standing.account, provider: wallProvider.value });
});
// Connecting is Full access's, and that of someone given AI accounts of their own (the daemon refuses anyone else's
// sign-in): anyone else's card says who can.
const { canShip } = useTier();
const { holds } = useAccess();
const mayConnect = computed(() => canShip.value || holds(`ownAccounts`));
const connectTo = computed(() => modelsHref({ open: accessWall.value?.provider }));
const retestHint = computed((): Tip => ({ title: t(`chat.accessWall.retestTitle`), note: t(`chat.accessWall.retestNote`) }));
// Straight to the pane's view, not through the composer's Continue: here the person asks for exactly that attempt.
const retest = (): void => {
    if (!continuing.value) {
        void continueTurn({ retest: true });
    }
};
const status = computed(
    () =>
        wallStatus.value ??
        (accountBlock.value !== undefined ? sendBlockLine(accountBlock.value) : pickUp.value === undefined ? `` : pickUpStatus(pickUp.value, now.value, props.spentUntil)),
);

// The account this would run on is spent until a named reopen: whatever stopped the turn, that is the wall now. A press
// before it is refused before anything runs, so the card's press steps back to a quiet Try now (the reopen is the
// provider's estimate, and can come early). Continuing at the reopen is the composer's time-labelled button and Enter,
// right under this card, and is not drawn here a second time. A retry ladder could only spend its tries on that refusal,
// so its question is not asked; a held limit turn's own question still is, since its answer is the appointment.
const spent = computed(() => props.spentUntil !== undefined);
// The wall the account's other ways on answer for: a spent allowance, whether it stopped the turn or stands in its way.
const allowanceWall = computed(() => ending.value === `limit` || (spent.value && ending.value !== `flagged`));

// The press, by the one rule the composer and the board card read too (pressWay.ts): which press, and whether it goes.
const pressWay = computed(() => {
    const facts = { state: servingState.value, spentUntil: props.spentUntil, accessWall: accessWall.value !== undefined };
    return pickUp.value === undefined ? undefined : pressWayOf({ ...facts, pickUp: pickUp.value, continuing: continuing.value, now: now.value });
});

// A held turn resends unchanged: nothing is added to the conversation, so pressing it twice is free. The reset
// shown is the provider's own guess and is routinely early; pressing before it costs one refused request.
const continueKeys = computed(() => (!mobile.value && props.enterContinues === true ? keyCap(`enter`) : undefined));
// Press cost, shown to un-hide it: a held turn that ran re-reads its whole context cold; one refused at the door
// opens a fresh session with a short hand-off (both measured by the daemon at failure, PickUp.held).
const continueHint = computed((): TooltipValue => {
    const press = pressWay.value;
    if (press?.rest === `cooling`) {
        return t(`chat.chatContinueStrip.resting`);
    }
    // A reading in the way with no reopen to wait for: the press tries past it, and names it rather than a reset nobody knows.
    if (press?.reading !== undefined) {
        const rows = [{ label: t(`chat.composerIntent.lastReading`), value: sendBlockTitle(press.reading) }];
        return { title: t(`chat.chatContinueStrip.tryNow`), rows, note: t(`chat.chatContinueStrip.tryReadingNote`) };
    }
    const keys = continueKeys.value;
    // Before a reopen still ahead (the account's, or an unheld allowance's own) the press is a try: worth one, since the
    // reopen is an estimate, and said as such.
    const trying = press?.kind === `tryThenAt` || press?.kind === `try` ? t(`chat.chatContinueStrip.tryNowNote`) : undefined;
    if (pickUp.value?.held !== undefined) {
        const cost = pressCost(pickUp.value.held);
        const label = {
            reread: t(`chat.chatContinueStrip.rereads`),
            handoff: t(`chat.chatContinueStrip.handoff`),
            trim: t(`chat.chatContinueStrip.trimStarts`),
            summary: t(`chat.chatContinueStrip.summaryStarts`),
        };
        return {
            title: trying === undefined ? t(`chat.chatContinueStrip.resendUnchanged`) : t(`chat.chatContinueStrip.tryNow`),
            keys,
            rows:
                cost === undefined
                    ? []
                    : [
                          {
                              label: label[cost.kind],
                              value: t(`chat.chatContinueStrip.aboutTokens`, { tokens: formatTokens(cost.tokens) }),
                          },
                      ],
            note: trying ?? t(`chat.chatContinueStrip.mayBeatReset`),
        };
    }
    return trying === undefined ? { title: t(`chat.chatContinueStrip.pickUp`), keys } : { title: t(`chat.chatContinueStrip.tryNow`), note: trying };
});

// The provider's safety classifier stopped the turn. No standing answer: each time, the person sends it again on this
// model (the daemon cuts the stopped response out of the session first) or picks another, which the conversation then
// stays on, as a pick in the picker would.
const flagged = computed(() => ending.value === `flagged`);
const modelLabel = computed(() => shortModelLabel(modelLabelFor(provider.value, model.value)));
const otherModels = computed(() =>
    flagged.value
        ? modelOptionsFor(provider.value).filter((option) => option.value !== model.value && option.helperOnly === undefined && option.foldedInto === undefined)
        : [],
);
const retryHint = computed((): Tip => ({
    title: t(`chat.chatContinueStrip.retryTitle`),
    keys: continueKeys.value,
    note: t(`chat.chatContinueStrip.retryNote`),
}));
const otherModelHint = computed((): Tip => ({
    title: t(`chat.chatContinueStrip.otherModelTitle`),
    note: t(`chat.chatContinueStrip.otherModelNote`),
}));
const modelsOpen = ref(false);
const modelsAnchor = ref<HTMLElement>();
watch(
    () => props.visible && flagged.value,
    (open) => {
        if (!open) {
            modelsOpen.value = false;
        }
    },
);
const continueOnModel = (value: string): void => {
    modelsOpen.value = false;
    if (continuing.value) {
        return;
    }
    selectModel({ provider: provider.value, value });
    emit(`continue`);
};

// What the reset press spends: a once-a-week grant, said before it is gone.
const resetTip = computed((): Tip => ({
    title: t(`chat.chatContinueStrip.resetTitle`),
    rows: [{ label: t(`chat.chatContinueStrip.resetSpends`), value: t(`chat.chatContinueStrip.oneWeeklyReset`) }],
    note: t(`chat.chatContinueStrip.weeklyUntouched`),
}));

// The way on that skips waiting entirely: read off the reason since this needs only another pool with room.
// limitFallback.ts judges which account may be offered, and the same reading names the `move` answer below. A sandbox too
// old to move a conversation (accountsOutdated) is offered none: the card says it needs an update instead.
// Beside an account the reading blocks as well (an organisation switched it off): the chat stays on the account it is
// marked as on (runServing.ts), so the one that can take it over is this menu's to offer.
const blocked = computed(() => accountBlock.value !== undefined && ending.value !== `flagged`);
const fallback = heldOffer(() => continuing.value, () =>
    !(allowanceWall.value || blocked.value) || accountsOutdated.value
        ? undefined
        : fallbackAccount(provider.value, account.value, accounts.value, model.value === `` ? undefined : { id: model.value }),
);
// Said only where another account is connected, the one case the move would have been offered.
const outdated = computed(() => allowanceWall.value && accountsOutdated.value && accounts.value.length > 1);

// The one question, asked through the control every wall shares (TurnBreakQuestion): a flagged turn has none, since the
// person picks each time, nor a turn only a press sends again (pickUp.ts waitsForPress), which no answer would. A stop
// memory killed is asked the memory kill's question (pickUp.ts memoryKilled), the one its hold goes by. On a spent account
// it is asked only where its answer is the appointment (a held limit turn): a ladder's or an outage's tries could only be
// refused before the reopen, and the composer's press books the continuation.
const breakWall = computed((): TurnBreak | undefined => {
    const wall = ending.value;
    if (wall === undefined || !isTurnBreak(wall) || waitsForPress(pickUp.value)) {
        return undefined;
    }
    if (spent.value && props.atReopen !== `arm` && props.atReopen !== `armed`) {
        return undefined;
    }
    return memoryKilled(pickUp.value) ? `memoryKill` : wall;
});
const fallbackName = computed(() => (fallback.value === undefined ? undefined : fallbackLabel(fallback.value)));

// What an answer will actually do, and when, for its pill's hover: the countdown the owner reads on demand, not a line.
const describeNext = (policy: TurnBreakPolicy): string | undefined => {
    const own = policy === `resend` ? turnTime.own.value : undefined;
    if (own !== undefined) {
        return t(`chat.turnBreak.goesAt`, { when: laterLabel(own, now.value, titleOf) });
    }
    return pickUp.value === undefined ? undefined : pickUpNext(pickUp.value, policy, now.value, provider.value);
};

// When a held turn goes again, on the "Send again" that sends it, and the panel that changes it (heldTurnTime.ts): at the
// reset the status line above counts down to, or at the time somebody gave it.
const turnTime = useHeldTurnTime(paneView);
const titleOf = (id: string): string | undefined => {
    const agent = agentById(id);
    return agent === undefined ? undefined : agentDisplayTitle(agent);
};
const sendsWhen = computed((): string | undefined => {
    const own = turnTime.own.value;
    if (own === undefined) {
        return turnTime.resetAt.value === undefined ? undefined : t(`chat.turnBreak.atReset`);
    }
    return own.kind === `at`
        ? t(`chat.turnBreak.atTime`, { when: bookedClock(own.at, now.value) })
        : t(`chat.turnBreak.afterAgent`, { title: titleOf(own.conversationId) ?? t(`chat.sendLater.anotherAgent`) });
});
const timeAnchor = ref<HTMLElement>();
const timeOpen = ref(false);
const openTime = (pill: HTMLElement): void => {
    timeAnchor.value = pill;
    timeOpen.value = !timeOpen.value;
};

// What only this card can do once an answer is saved.
const chosen = (next: TurnBreakPolicy): void => {
    const wall = breakWall.value;
    if (wall === undefined) {
        return;
    }
    // Waiting for a press leaves no time it goes at by itself.
    if (next === `wait` && wall === `limit`) {
        turnTime.forget();
    }
    // The daemon books a move only as a refusal lands, so choosing it afterwards would otherwise just leave the turn
    // waiting for the reset under a pill that says "Move": the answer promises a move at once, so this one moves now,
    // keeping the session by the daemon's own rule (sibling-account.ts bookLimitMove).
    if (next === `move` && wall === `limit` && fallback.value !== undefined && pickUp.value?.held?.moving === undefined) {
        void continueOnFallback(carriesOnMove.value, handoff.value);
    }
};

// How the held turn continues once its cache is cold, where a spent allowance left a choice (HandoffQuestion): the
// person's pick, else the sandbox's suggestion, which every press below sends and the daemon also keeps on the hold.
const handoffOffer = computed(() => (ending.value === `limit` ? pickUp.value?.held?.handoff : undefined));
const handoff = computed(() => handoffPicked(pickUp.value?.held));
const pickHandoff = (next: HandoffMode): void => {
    if (reachable.value) {
        void chooseHandoff(next);
    }
};
const pressContinue = (): void => {
    if (!continuing.value) {
        emit(`continue`, handoff.value === undefined ? undefined : { handoff: handoff.value });
    }
};

// The only control here that changes whether a press can work, rather than when: reopens the account's five-hour
// window on demand (once a week), leaving the weekly pool alone. Asked about the conversation's own account pick
// when it has one, since the chat may have been re-pointed since the refusal; limitReset.ts holds the mechanism.
const limitAccount = computed(() => {
    if (ending.value === `limit`) {
        return account.value ?? agentById(conversation.value.conversationId)?.account;
    }
    // A turn that stopped some other way on a spent account: the account the press would run on is the one in the way.
    return allowanceWall.value ? (account.value ?? servingAccount.value ?? agentById(conversation.value.conversationId)?.account) : undefined;
});
// Asked once, when the strip appears: the probe claims the account is at the wall, true only while shown.
watch(limitAccount, (id) => void askLimitReset(id, conversation.value.box.value), { immediate: true });
const resetOffer = computed(() => (limitAccount.value === undefined ? undefined : limitResetFor(limitAccount.value)));

// The one control that spends something scarce: a successful claim continues immediately rather than making the
// user press Continue too. Whether the button survives its own failure is limitReset.ts's call — an answer about
// the account retires it, a failed request leaves it to retry. The claim is the account's, kept beyond this strip, so
// a strip drawn again while it is out (the pane closed and reopened, another chat on the same account, the send caret's
// own reset) cannot press a second one, and the answer is still there to read. The continue is the claim's own work
// (claimAndContinue), not an emit after it: switching chats while the claim was out unmounted this strip, the emit went
// nowhere, and the week's reset was spent on a turn that never went on.
const reset = useOperation<LimitResetClaim>(() => limitResetKey(limitAccount.value));
const resetting = reset.busy;
const resetNote = computed(() => {
    const claim = reset.value.value;
    return claim === undefined || claim.result === `reset` ? undefined : limitResetNote(claim);
});
const canReset = computed(() => resetOffer.value?.available === true);
const useLimitReset = async (): Promise<void> => {
    const id = limitAccount.value;
    if (id === undefined || !reachable.value) {
        return;
    }
    // Taken now, while this strip is the chat's: the run outlives it.
    const chat = conversation.value;
    const from = pressed();
    const ended = await reset.run(limitResetRun(() => claimAndContinue(chat, id, from)));
    // The turn is going again already; what is left is the pane's, keeping it in view, if this strip is still drawn.
    if (ended?.state === `done` && ended.value?.result === `reset`) {
        emit(`continued`);
    }
};

// The caret holds press VARIANTS only, never an automation: those are answers to the question above, and a way to arm
// one from two places is how the surfaces drifted apart before. Two rows at most, and only when a sibling account with
// room exists.
const waysOpen = ref(false);
const waysAnchor = ref<HTMLElement>();
const hasMenu = computed(() => fallback.value !== undefined);
const mark = computed((): IconName => (accessWall.value !== undefined ? `lock` : props.ready && !spent.value ? `pause` : `clock`));
// An emptied menu also closes it: an empty strip shouldn't leave a floating panel behind.
watch(
    () => props.visible && hasMenu.value,
    (open) => {
        if (!open) {
            waysOpen.value = false;
        }
    },
);

// The same Continue, on the account picked with it. `carry` keeps the provider session (re-reads once, cold); fresh
// reseeds from the record (a short hand-off, and anything not recorded is lost). Where the turn is not this sandbox's to
// move (another box, an older sandbox holding nothing), the pick then the press.
const continueOnFallback = async (carry: boolean, way?: HandoffMode): Promise<void> => {
    const target = fallback.value;
    if (target === undefined || !reachable.value || continuing.value) {
        return;
    }
    waysOpen.value = false;
    if (await continueOn(target.id, carry, way)) {
        return;
    }
    conversation.value.selection.apply({ kind: `selectAccount`, account: target.id });
    emit(`continue`, { carry, ...(way === undefined ? {} : { handoff: way }) });
};
// No session crosses providers: where the composer stands on another provider than the one the daemon holds the turn on,
// the move is a fresh start or a summary (TurnClient.continueOn hands it to the press), never the session carried.
const crossesProviders = computed(() => {
    const session = conversation.value.session.value;
    return session !== undefined && session.provider !== provider.value;
});
const canCarry = computed(() => pickUp.value?.held?.ran === true && !crossesProviders.value);
// What the `move` answer carries when chosen on a held turn: the same line the daemon draws when it books the move itself.
const carriesOnMove = computed(() => {
    const tokens = pickUp.value?.held?.contextTokens;
    return canCarry.value && tokens !== undefined && tokens < HANDOFF_CARRY_UNDER;
});
const carryLine = computed(() => {
    const tokens = pickUp.value?.held?.contextTokens;
    return tokens === undefined
        ? t(`chat.chatContinueStrip.keepsSessionUnmeasured`)
        : t(`chat.chatContinueStrip.keepsSessionRereading`, { tokens: formatTokens(tokens) });
});
const freshLine = computed(() => {
    const tokens = pickUp.value?.held?.handoffTokens;
    return tokens === undefined
        ? t(`chat.chatContinueStrip.freshSessionShortHandoff`)
        : t(`chat.chatContinueStrip.freshSessionSizedHandoff`, { tokens: formatTokens(tokens) });
});

// The menu's rows, in the order they are offered: the other account twice when the session is worth carrying — one
// press, two prices.
const waysRows = computed((): readonly { key: string; icon: IconName; title: string; note: string; press: () => void }[] => {
    const target = fallback.value;
    if (target === undefined) {
        return [];
    }
    // A held turn with a choice of hand-offs moves the way the card's Hand-off row says: one row, that way's words.
    const offer = handoffOffer.value;
    const way = handoff.value;
    if (offer !== undefined && way !== undefined) {
        return [
            {
                key: `move`,
                icon: `user` as IconName,
                title: t(`chat.chatContinueStrip.continueOnWith`, { fallback: fallbackLabel(target) }),
                note: handoffLine(offer, way),
                press: () => void continueOnFallback(way !== `summary`, way),
            },
        ];
    }
    return [
        ...(canCarry.value
            ? [
                  {
                      key: `carry`,
                      icon: `user` as IconName,
                      title: t(`chat.chatContinueStrip.continueOnKeepingSession`, { fallback: fallbackLabel(target) }),
                      note: carryLine.value,
                      press: () => void continueOnFallback(true),
                  },
              ]
            : []),
        {
            key: `fresh`,
            icon: `user` as IconName,
            title: canCarry.value
                ? t(`chat.chatContinueStrip.continueOnFresh`, { model: fallbackLabel(target) })
                : t(`chat.chatContinueStrip.continueOn`, { model: fallbackLabel(target) }),
            note: freshLine.value,
            press: () => void continueOnFallback(false),
        },
    ];
});
</script>

<template>
    <!-- What happened, said in full, and the press that skips whatever is booked below; a wall a person must answer in the warning's colour. -->
    <ChatDockLine v-if="shown" seat="stopped" :about="`${conversation.conversationId}:${accessWall === undefined ? ending : `wall`}`" :icon="mark" :tone="accessWall !== undefined ? `warning` : `quiet`" :title="status" prose role="status" :data-access-wall="accessWall !== undefined || undefined">
        <template #actions>
            <!-- What the press spends, said on the control that spends it: a once-a-week grant, worth telling the user about before it's gone. -->
            <Button
                v-if="canReset"
                size="small"
                thumb
                tier="quiet"
                :disabled="!reachable || resetting"
                v-tooltip.top="resetTip"
                @click="useLimitReset"
            >
                <Icon name="refresh" class="mr-1 text-2xs" />{{
                    resetting ? t(`chat.chatContinueStrip.resetting`) : t(`chat.chatContinueStrip.resetLimitNow`)
                }}
            </Button>
            <!-- A person is needed (accessWall.ts): the fix is bright, the retry quiet, so nothing bright here sends into the same refusal.
                 Words waiting in the queue carry their own quiet press beside them (ChatHeldMessages), so it is not drawn twice. -->
            <template v-if="accessWall !== undefined">
                <Button v-if="waiting.length === 0" size="small" thumb tier="quiet" :disabled="continuing" :loading="continuing" v-tooltip.top="retestHint" @click="retest">
                    {{ accessWall.account === undefined ? t(`chat.accessWall.tryAgain`) : t(`chat.accessWall.tryAccountAgain`, { account: accessWall.account }) }}
                </Button>
                <Button v-if="mayConnect" :as="RouterLink" :to="connectTo" size="small" thumb :tier="accessWall.elsewhere ? `boring` : `accent`">
                    {{ t(`chat.accessWall.connect`, { provider: wallProvider }) }}
                </Button>
                <span v-else class="text-2xs text-subtle">{{ t(`chat.chatAccountPanel.whoConnects`) }}</span>
                <ChatChooseModelButton v-if="accessWall.elsewhere" tier="accent" :label="t(`chat.accessWall.chooseAnother`)" />
            </template>
            <!-- A flagged turn's two ways on, both a press: the same model again, or another one picked here. -->
            <template v-else-if="flagged">
                <span ref="modelsAnchor" class="flex">
                    <Button
                        v-if="otherModels.length > 0"
                        size="small"
                        tier="boring"
                        :disabled="!ready || continuing"
                        :aria-expanded="modelsOpen"
                        v-tooltip.top="otherModelHint"
                        @click="modelsOpen = !modelsOpen"
                    >
                        {{ t(`chat.chatContinueStrip.continueOnOther`) }}<Icon name="chevron-down" class="ml-1 text-2xs" />
                    </Button>
                </span>
                <Button tier="accent" size="small" thumb :disabled="!ready || continuing" :loading="continuing" :aria-label="t(`chat.chatContinueStrip.retryOn`, { model: modelLabel })" v-tooltip.top="retryHint" @click="pressContinue">
                    {{ t(`chat.chatContinueStrip.retryOn`, { model: modelLabel }) }}
                </Button>
            </template>
            <!-- Something in the way: the account spent until a named reopen (continuing then is the composer's own press), or a wall with none to wait for (spent with none published, an account blocked, an unheld allowance before its own reset). Trying is a quiet press, and it goes, since readings lag the provider and a refused try costs nothing. -->
            <Button v-else-if="spent || pressWay?.kind === `try`" size="small" thumb tier="quiet" :disabled="!ready || continuing" :loading="continuing" :aria-label="t(`chat.chatContinueStrip.tryNow`)" v-tooltip.top="continueHint" @click="pressContinue">
                {{ t(`chat.chatContinueStrip.tryNow`) }}
            </Button>
            <!-- The card's one solid press: every other control here decides WHEN, this one does it now. -->
            <Button tier="accent" v-else size="small" thumb :disabled="!ready || continuing" :loading="continuing" :aria-label="t(`ui.action.continue`)" v-tooltip.top="continueHint" @click="pressContinue">
                {{ t(`ui.action.continue`) }}
            </Button>
            <span v-if="hasMenu" ref="waysAnchor" class="flex" data-dock-tight>
                <Button
                    size="small"
                    thumb
                    tier="quiet"
                    data-dock-tight
                    :disabled="!reachable || continuing"
                    :aria-label="t(`chat.chatContinueStrip.otherWaysOn`)"
                    :aria-expanded="waysOpen"
                    v-tooltip.top="t(`chat.chatContinueStrip.otherAccounts`)"
                    @click="waysOpen = !waysOpen"
                >
                    <Icon name="chevron-down" class="text-2xs" />
                </Button>
            </span>
        </template>
        <!-- The one question. Exactly one answer is selected, so nothing on this card can promise two automations. -->
        <TurnBreakQuestion
            v-if="breakWall !== undefined && accessWall === undefined"
            :ending="breakWall"
            :conversation-id="conversation.conversationId"
            :account="fallbackName"
            :describe="describeNext"
            :standing="turnTime.booked.value === undefined ? undefined : `resend`"
            :when="breakWall === `limit` ? sendsWhen : undefined"
            :timed="times === true && turnTime.settable.value"
            :time-open="timeOpen"
            :disabled="!connected"
            @chosen="chosen"
            @time="openTime"
        />
        <!-- The second question a spent allowance asks: how the held turn continues once its cache is cold. The sandbox
             suggests a way and preselects it; the pick is the person's, and every way on above uses it. Spaced off the first
             question's row, so the two rows' selected pills don't sit flush against each other. -->
        <HandoffQuestion
            v-if="handoffOffer !== undefined && accessWall === undefined"
            :offer="handoffOffer"
            :disabled="!connected || !reachable"
            :class="breakWall !== undefined && `mt-1.5`"
            @choose="pickHandoff"
        />
        <!-- What came back when the reset changed nothing: these are full sentences, so they get their own line. -->
        <span v-if="resetNote !== undefined" class="text-2xs text-subtle">{{ resetNote }}</span>
        <!-- A sandbox too old to move a conversation: no other account is offered, and this says why and how to update. -->
        <SandboxOutdatedNotice v-if="outdated" :missing="t(`chat.chatContinueStrip.outdatedMissing`)" />
    </ChatDockLine>
    <HeldTurnTimePanel v-if="shown && turnTime.settable.value" v-model="timeOpen" :anchor="timeAnchor" cross="start" />
    <!-- The models a flagged turn can go on with: picking one switches the conversation to it and sends the turn again. -->
    <ResponsiveOverlay
        v-model="modelsOpen"
        :anchor="modelsAnchor"
        cross="end"
        :header="t(`chat.chatContinueStrip.continueOnOther`)"
        panel-class="w-72 p-1"
    >
        <div class="flex max-h-80 flex-col overflow-y-auto p-1">
            <button
                v-for="option in otherModels"
                :key="option.value"
                type="button"
                class="ui-row-select flex flex-col rounded-lg px-2.5 py-1.5 text-left max-md:py-3"
                @click="continueOnModel(option.value)"
            >
                <span class="truncate text-sm text-content md:text-xs">{{ shortModelLabel(option.label) }}</span>
                <span v-if="option.description !== undefined" class="truncate text-2xs text-subtle">{{ option.description }}</span>
            </button>
        </div>
    </ResponsiveOverlay>
    <!-- The press's variants, shown in the dropdown when another account could take this turn. -->
    <ResponsiveOverlay v-model="waysOpen" :anchor="waysAnchor" cross="end" :header="t(`chat.chatContinueStrip.otherWaysOn`)" panel-class="w-80 p-1">
        <div class="flex flex-col p-1">
            <button
                v-for="way in waysRows"
                :key="way.key"
                type="button"
                class="ui-row-select flex items-start gap-2 rounded-lg px-2.5 py-1.5 text-left max-md:py-3 text-sm md:text-xs"
                @click="way.press"
            >
                <Icon :name="way.icon" class="text-xs text-subtle" />
                <span class="flex min-w-0 flex-col">
                    <span class="truncate text-sm text-content md:text-xs">{{ way.title }}</span>
                    <span class="text-2xs text-subtle">{{ way.note }}</span>
                </span>
            </button>
        </div>
    </ResponsiveOverlay>
</template>
