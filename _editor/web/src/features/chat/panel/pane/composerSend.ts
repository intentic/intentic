import { keyCap } from "@intentic/ui/keys";
import type { EditorContext } from "@intentic/sandbox-contract/schemas/agent";
import type { IconName, TooltipValue } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { t as translate, useT } from "@intentic/ui/i18n";
import { computed, type Ref } from "vue";
import {
    bookable,
    type ComposerSituation,
    type ComposerWords,
    continueBookable,
    continueOffered,
    continueVisible,
    placeholderFor,
    reopenHintFor,
    reopenPressOf,
    type ReopenPress,
    sendable,
    sendAnyway,
    sendAnywayHint,
    sendAnywayLine,
    sendHintFor,
    sendIntentOf,
    type SendIntent,
    sendRefusal,
    sendRefusalTitle,
    unconnectedHint,
    unconnectedPlaceholder,
    waitsForReopen,
} from "../../composer/composerIntent";
import type { InputHistory } from "../../drafts/inputHistory";
import { continueKeyHintOf, continueNameOf } from "./continueKeyHint";
import { appointmentOf } from "../../../../models/conversations/drafts/bookings";
import { bookedClock, laterLabel, reopenBooking, type SendLater } from "../../../../models/conversations/drafts/sendLater";
import type { RunThrough } from "../../models/run-settings/useRunThrough";
import { startFaces } from "../../models/several/startFaces";
import type { ChatRouting } from "../../routing/chatRoute";
import { type ContinueOptions, type PickUp, pickUpReady, pickUpShort, wakesHeldUntil } from "../../../../models/conversations/endings/pickUp";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { formatReset } from "../../../../models/providers/usage/usageStatus";
import { sendBlockOf } from "../../../../models/providers/sendAvailability";
import { type DegradedNote, degradedNote } from "../../../../models/providers/capacity/degradedNote";
import { anyProviderReady } from "../../../../models/providers/access";
import { providerWithheld } from "../../../../models/providers/aiReach";
import { track } from "../../../../app/analytics";
import { invalidateAgentTranscript } from "../../../../models/conversations/transcript/agentTranscript";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import type { ConversationView } from "../../../../models/conversations/panel/useChat-view";
import { uploading } from "../../drafts/useChatAttachments";
import { useFreshAgentSend } from "./freshAgentSend";
import { useComposerSpend } from "./composerSpend";
import { useContinueLater } from "./continueLater";
import type { DockAnswer } from "../dock/dockAnswer";
import { planAnswers, useAskAnswer } from "./cardAnswers";
import { spentUntilOf } from "../../../../models/conversations/accounts/runServing";
import { pressGoes } from "../../../../models/conversations/endings/pressWay";

// What one pane's Send means and does. The meaning is composerIntent.ts's ladder read against this composer's state
// (what it says, whether it may, what Stop and the queue will do); the doing is the press itself, in the precedence
// the intents are named in: speak as the agent, spend an armed edit, a run-through badge, Continue, then a message.
//
// A SANDBOX THAT DOES NOT ANSWER NEVER REFUSES A PRESS (2026-12-27: Send used to grey out with "Sandbox busy / Keep typing",
// which left the reader to watch for it and press again). A message, booked or not, leaves the box at the press and waits in
// the outbox (turnOutbox.ts); a press on something only the sandbox has is held with its words in the box (heldPress.ts).
// Each goes by itself once the sandbox answers.

export interface SendHost {
    readonly view: ConversationView;
    // The Agent pill: armed, the next press places the words as the agent's (no turn) and disarms itself.
    readonly voiceAgent: Ref<boolean>;
    // The chip offering the file in view: whether this send carries it, and what it carries.
    readonly editorContext: { readonly include: Ref<boolean>; readonly forSend: () => EditorContext | undefined };
    readonly runThrough: Pick<RunThrough, "armed" | "clearFailures" | "claimSend">;
    readonly route: Pick<ChatRouting, "beforeSend" | "reads">;
    // The sandbox's recall ring every sent sentence joins.
    readonly history: Readonly<Ref<InputHistory | undefined>>;
    // The sandbox this chat lives in is known not to answer (sandboxAway.ts).
    readonly away: Readonly<Ref<boolean>>;
    // Whether the reader may drive this chat. One who may not has no composer (ChatPane draws a read-only line in its
    // place), and nothing here sends, continues or answers a plan for them.
    readonly canDrive: Readonly<Ref<boolean>>;
    readonly mobile: Readonly<Ref<boolean>>;
    readonly words: Readonly<Ref<ComposerWords>>;
    // Re-arms following the transcript's newest row.
    readonly pin: () => void;
    // Re-measures the emptied box and puts the caret back in it, once the DOM has caught up.
    readonly refocus: () => void;
    // What a press with nothing to send with does instead: points at the account notice's one way on (accountNudge.ts).
    readonly nudgeConnect: () => void;
    // Sets a conversation's limit answer to resend, unless something already arms it: what sends a scheduled message
    // again when the reopen it was booked for came too early and was refused. Runs beside the send, never ahead of it (a
    // chat's first message is what registers it), which is safe because the daemon asks the answer afresh at the refusal.
    readonly armLimitResend: (chat: Conversation) => Promise<void>;
    // Whether that answer already sends a held turn again by itself: then a bare press on a spent account has nothing
    // left to set, and its button says the turn goes by itself instead.
    readonly limitArmed: Readonly<Ref<boolean>>;
    // Whether this composer may book a message for a time or another agent's land (the send's own caret, ChatPane).
    readonly laterOffered: Readonly<Ref<boolean>>;
    // The question over the box, which what is in it is the reply to (dockAnswer.ts); none where no dock stands over the composer.
    readonly dockAnswer?: DockAnswer;
    // The title an agent's card goes by, for a message booked to wait for it.
    readonly titleOf: (conversationId: string) => string | undefined;
}

// The blocked reading a press sends past (composerIntent's sendAnyway): whether it does, the status line's words (the
// refusal first, which outranks it) and the press's hover. Below both, the provider itself failing or throttling turns
// (degradedNote.ts): a press still sends, and the words say the turn meets an outage and when the sandbox tries again.
const anywayReadings = (
    situation: Readonly<Ref<ComposerSituation>>,
    refusal: Readonly<Ref<string | undefined>>,
    outage: Readonly<Ref<DegradedNote | undefined>>,
) => {
    const block = computed(() => sendAnyway(situation.value));
    return {
        block,
        on: computed(() => block.value !== undefined),
        statusBlock: computed(() => refusal.value ?? (block.value === undefined ? outage.value?.line : sendAnywayLine(block.value))),
        hint: computed((): TooltipValue => {
            if (block.value !== undefined) {
                return sendAnywayHint(block.value);
            }
            return outage.value === undefined ? undefined : { title: outage.value.title, tone: `warning`, note: outage.value.retry };
        }),
    };
};

// The turn as the composer treats it: live as the card says it too (ConversationView.turnLive), a run to stop or steer only
// where one goes (never a resume, whose words wait behind it); one a person ended is over here from the press, so what is
// typed next is the next turn's (TurnClient.say waits the unwind out), never words for it or an answer to its card.
const composerTurn = ({ turnLive, turnStoppable, ending, awaitingDecision, pendingPlanMessage, pendingAskMessage }: ConversationView) => ({
    live: computed(() => turnLive.value && ending.value === undefined),
    stoppable: computed(() => turnStoppable.value && ending.value === undefined),
    parked: computed(() => awaitingDecision.value && ending.value === undefined),
    planMessage: computed(() => (ending.value === undefined ? pendingPlanMessage.value : undefined)),
    askMessage: computed(() => (ending.value === undefined ? pendingAskMessage.value : undefined)),
});

// When the reader picked for the next message to go, where this composer may book one (sendLater.ts).
const laterPick = (host: Pick<SendHost, "view" | "laterOffered">) =>
    computed(() => (host.laterOffered.value ? host.view.conversation.value.sendLater.value : undefined));

type Spending = ReturnType<typeof useComposerSpend>;

// The press on a new chat of several models (severalStarts.ts): how many conversations it starts, and for the hover when
// each goes, where that is not at the press: at the time the reader picked, else when its own account has room. The chips
// over the words name them. A chat on one model starts one.
const severalPress = (view: ConversationView, picked: Readonly<Ref<string | undefined>>, now: Readonly<Ref<number>>) => {
    const t = useT();
    const faces = computed(() => startFaces(view.conversation.value, now.value));
    const starts = computed(() => faces.value.length);
    return {
        starts,
        several: computed(() => starts.value > 1),
        hint: computed((): TooltipValue => {
            const goes = faces.value.map((face) => ({ label: face.model, value: picked.value ?? face.waits ?? face.blocked }));
            if (goes.every(({ value }) => value === undefined)) {
                return undefined;
            }
            const title = t(`chat.several.starts`, { count: starts.value });
            const rows = goes.map(({ label, value }) => ({ label, value: value ?? t(`chat.several.now`) }));
            return faces.value.some((face) => face.blocked !== undefined) ? { title, rows, tone: `warning` } : { title, rows };
        }),
    };
};

// The scheduled press as the row draws it: a time-labelled button for a spent account's reopen or a booked message.
const scheduledPress = (press: {
    // The time the reader picked, where this press books it (a send, or an armed edit), or the one the held turn goes at.
    readonly booked: Readonly<Ref<SendLater | undefined>>;
    // Whether the press waits for the spent account's reopen (composerIntent.ts waitsForReopen).
    readonly waits: Readonly<Ref<boolean>>;
    readonly spentUntil: Readonly<Ref<number | undefined>>;
    readonly now: Readonly<Ref<number>>;
    readonly words: Readonly<Ref<ComposerWords>>;
    readonly titleOf: (conversationId: string) => string | undefined;
}) => {
    const { booked } = press;
    return {
        // The button's label: when it goes, in the few characters the send has, or the agent whose land it waits for.
        // A booked time reads as the clock it was picked as ("21:00", "Tue 09:00"), the hour the menu marks; a spent
        // allowance's reopen counts down while it is near ("40m"), since nobody picked it. The send says it alone: no
        // pill beside it repeats it. Undefined for every other press.
        scheduledLabel: computed(() => {
            const picked = booked.value;
            if (picked !== undefined) {
                return picked.kind === `at`
                    ? bookedClock(picked.at, press.now.value)
                    : (press.titleOf(picked.conversationId) ?? translate(`chat.sendLater.anotherAgent`));
            }
            const until = press.spentUntil.value;
            return press.waits.value && until !== undefined ? pickUpShort(until, press.now.value) : undefined;
        }),
        // Which time the press names: one the reader picked, or the reopen nobody picked; undefined for a press that goes now.
        scheduledKind: computed((): `picked` | `reopen` | undefined => {
            if (booked.value !== undefined) {
                return `picked`;
            }
            return press.waits.value && press.spentUntil.value !== undefined ? `reopen` : undefined;
        }),
        // What the press waits for, as its glyph: a clock for a time, a link for another agent's land.
        scheduledIcon: computed<IconName>(() => (booked.value?.kind === `after` ? `link` : `clock`)),
        // The whole sentence for the press's accessible name: when it goes.
        scheduledWhen: computed(() =>
            booked.value === undefined ? press.words.value.reopens : (press.words.value.later ?? laterLabel(booked.value, press.now.value, press.titleOf)),
        ),
    };
};

// How a stopped turn goes on once the spent account reopens, when it may: a held limit turn by its own appointment (the
// limit answer, which the press sets or finds set), anything else by a continuation booked for the reopen, which only a
// sandbox that books can hold. A flagged turn has neither: only its own card re-runs it, without the stopped response,
// and a booked word would send it again with that response still in the session.
const atReopenOf = (pick: PickUp | undefined, limitArmed: boolean): ReopenPress | `armed` | undefined => {
    if (pick === undefined || pick.reason === `flagged`) {
        return undefined;
    }
    if (pick.reason === `limit` && pick.held !== undefined) {
        return limitArmed ? `armed` : `arm`;
    }
    return supportsRoute(`agent.queueSchedule`) ? `book` : undefined;
};

// What a bare press does with a stopped turn: continue it now (an account with room, or a caller that just made room
// itself, ahead of a spent reading the usage feed has not caught up with), continue it at the reopen, or neither.
const barePressOf = (offered: boolean, press: ReopenPress | undefined, madeRoom: boolean, refusal: string | undefined): `now` | `reopen` | undefined => {
    if (refusal !== undefined) {
        return undefined;
    }
    if (offered || (press !== undefined && madeRoom)) {
        return `now`;
    }
    return press === undefined ? undefined : `reopen`;
};

// Continuing at the reopen, which is what the time-labelled button and Enter do, and no card above repeats: a held
// limit turn's answer is set to send it again then; any other turn gets its continuation booked for then, which waits in
// the queue drawn as scheduled (its own Change) and sends nothing before. The answer is set for a booking
// too, as for any scheduled send: a reopen the provider named too early refuses it, and it goes at the next. A failed
// write leaves the card's own control saying `wait`.
const reopenContinuation =
    (
        host: Pick<SendHost, "view" | "armLimitResend" | "pin">,
        whenThere: Spending["whenThere"],
        spentUntil: Readonly<Ref<number | undefined>>,
        press: Readonly<Ref<ReopenPress | undefined>>,
    ) =>
    (): void => {
        const until = spentUntil.value;
        const way = press.value;
        if (until === undefined || way === undefined) {
            return;
        }
        const chat = host.view.conversation.value;
        whenThere(chat, true, () => {
            // the write is optimistic and rolls back on failure, so the card's control saying `wait` is the report.
            void host.armLimitResend(chat).catch(() => undefined);
            if (way === `book`) {
                track(`message_sent`, { agent: chat.selection.provider.value, scheduled: true });
                // A Continue that waits as one, so nothing joins the chat as the reader's words.
                void chat.turn.scheduleContinue(reopenBooking(until));
            }
        });
        host.pin();
    };

// The readings a stopped turn on a spent account adds to the ladder's, each one computed off the same snapshot.
const reopenReadings = (on: {
    readonly situation: Readonly<Ref<ComposerSituation>>;
    readonly intent: Readonly<Ref<SendIntent>>;
    readonly continueOffer: Readonly<Ref<boolean>>;
    readonly spentUntil: Readonly<Ref<number | undefined>>;
    readonly now: Readonly<Ref<number>>;
    readonly goes: Readonly<Ref<boolean>>;
}) => {
    // How the strip's turn goes on at the reopen: the press that books or arms it, or that it already goes then.
    const atReopen = computed(() => on.situation.value.pickUp?.atReopen);
    // The bare press on a spent account with a stopped turn waiting: book its continuation, or arm its resend.
    const reopenPress = computed(() => reopenPressOf(on.situation.value));
    return {
        atReopen,
        reopenPress,
        // What the time-labelled button says on an empty box with a turn to continue: that press, or that it is already set.
        reopenShown: computed(() => (on.intent.value === `scheduled` && continueVisible(on.situation.value) ? atReopen.value : undefined)),
        // Whether the strip's own press goes now, by the rule the strip and the card read too (pressWay.ts), unless the box refuses.
        pressable: computed(() => on.goes.value && sendRefusal(on.situation.value) === undefined),
        // What Enter does on the empty box, said under it: continue now, or at the reopen the button beside it names.
        keyHint: computed(() => continueKeyHintOf(on.continueOffer.value, on.spentUntil.value, reopenPress.value, on.now.value)),
        name: computed(() => continueNameOf(on.spentUntil.value, reopenPress.value, on.now.value)),
    };
};

// A press's hover while the sandbox is away: what the press does as ever, and that it does it once the sandbox answers.
const whenAnswers = (hint: TooltipValue, note: string): TooltipValue => {
    if (!hint) {
        return note;
    }
    return typeof hint === `string` ? { title: hint, note } : { ...hint, note };
};

// The Stop press: offered for every live turn, a parked one included, naming what goes with it there.
// Plain words say Stop: a non-coder has no "turn" to stop, only an assistant that is working.
const stopPress = (host: Pick<SendHost, "mobile" | "away">, words: Readonly<Ref<ComposerWords>>, awaitingDecision: Readonly<Ref<boolean>>) => {
    const t = useT();
    return {
        stopLabel: computed(() =>
            words.value.plain === true
                ? t(`ui.action.stop`)
                : awaitingDecision.value
                  ? t(`chat.composerSend.stopTheTurn`)
                  : t(`chat.composerSend.stopGenerating`),
        ),
        stopHint: computed((): TooltipValue => {
            if (awaitingDecision.value) {
                return {
                    title: words.value.plain === true ? t(`ui.action.stop`) : t(`chat.composerIntent.stopTurn`),
                    note: t(`chat.composerIntent.discardsRequest`),
                };
            }
            const hint: TooltipValue = host.mobile.value ? t(`ui.action.stop`) : { title: t(`ui.action.stop`), keys: keyCap(`escape`) };
            return host.away.value ? whenAnswers(hint, t(`chat.chatPane.stopsWhenAnswers`)) : hint;
        }),
    };
};

export const useComposerSend = (host: SendHost) => {
    const { view, voiceAgent, history } = host;
    const { attachments, editing, awaitingDecision, pickUp, queued, connected, staged } = view;
    const { live, stoppable, parked, planMessage, askMessage: pendingAsk } = composerTurn(view);
    // The question that is up, where a dock says which; else the one the turn waits on.
    const askMessage = host.dockAnswer?.askMessage ?? pendingAsk;
    const t = useT();
    const later = laterPick(host);
    // The time somebody gave the turn a spent allowance holds, in the reset's place.
    const appointment = computed(() => appointmentOf(pickUp.value, view.bookedGroups.value, view.waiting.value));
    // Running only while something counts down to a named instant (an allowance reset, a press's rest after a refusal, a
    // booked time); nothing else here is timed.
    const paneNow = useNow(() => pickUp.value?.readyAt !== undefined || pickUp.value?.coolUntil !== undefined || view.spentReopensAt.value !== undefined || later.value?.kind === `at`);
    // When the account this send would run on reopens (ms), while that is still ahead; a reset the clock has passed is a
    // stale reading, and a plain send is the honest press for it. The rule every press that starts an agent reads too
    // (runServing.ts), so a run button and this Send cannot judge one model differently.
    const spentUntil = computed(() => spentUntilOf(view.servingState.value, paneNow.value));
    // The pane's words, plus what only a scheduled send says: when, and whether a turn already waiting goes ahead of it.
    const words = computed<ComposerWords>(() => {
        // Only a sandbox that books the whole queue lets a booking go with an ordinary send (`scheduled` is a hold only
        // there, bookings.ts holdOfQueue); one that books each message keeps every booking on its time.
        const base: ComposerWords = { ...host.words.value, heldGoesToo: view.queuePaused.value === `scheduled`, along: askAnswer.hasPicks.value ? t(`chat.dock.noteHint`) : host.dockAnswer?.along.value?.hint };
        const picked = later.value;
        const own: ComposerWords = picked === undefined ? base : { ...base, later: laterLabel(picked, paneNow.value, host.titleOf) };
        const until = spentUntil.value;
        if (until === undefined) {
            return own;
        }
        const waiting = pickUp.value?.reason === `limit` && pickUp.value.held !== undefined && appointment.value === undefined;
        return { ...own, reopens: formatReset(Math.round(until / 1_000), paneNow.value), followsWaiting: waiting };
    });
    // A press made here waits for the sandbox (heldPress.ts).
    const held = computed(() => view.conversation.value.held.standing.value);
    // One snapshot of the composer for the ladder; the pane supplies only what a mounted chat alone has.
    const situation = computed<ComposerSituation>(() => ({
        staged: staged.value,
        attached: attachments.value.length > 0,
        // While the sandbox is away nothing can go up, so a press waits for the files with everything else rather than
        // being refused for them; so does one already held.
        uploading: uploading(attachments.value) && !host.away.value && !held.value,
        uploadFailed: attachments.value.some((entry) => entry.status === `failed`),
        voiceAgent: voiceAgent.value,
        editing: editing.value !== undefined,
        pendingPlan: planMessage.value !== undefined,
        pendingAsk: askMessage.value !== undefined,
        streaming: live.value,
        awaitingDecision: parked.value,
        waitingOnYou: view.waitingOnYou.value,
        steerable: view.steerable.value && stoppable.value,
        // Read against the clock here: the pure ladder (PickUpSituation) must not ask what time it is.
        pickUp:
            pickUp.value === undefined
                ? undefined
                : {
                      ready: pickUpReady(pickUp.value, paneNow.value),
                      atReopen: atReopenOf(pickUp.value, host.limitArmed.value),
                      timed: appointment.value !== undefined,
                  },
        // Not the sandbox's own words a spent allowance holds (wakesHeldUntil): they go with the held turn, so they neither
        // hide the strip that says the limit and offers Continue, nor give a bare press a queue to send that cannot go. Nor the
        // held turn's own appointment, which that strip says and re-times.
        queued:
            queued.value.length -
            (appointment.value?.ids.length ?? 0) -
            (wakesHeldUntil(pickUp.value, view.waiting.value, paneNow.value, appointment.value?.booking) === undefined ? 0 : view.waiting.value.length),
        // Everything waiting is booked for later: a bare press then has nothing it may send now.
        queueScheduled: view.waiting.value.length === 0 && view.bookedGroups.value.length > 0,
        waitingToSend: view.conversation.value.turn.outbox.entries.value.length > 0,
        connected: connected.value,
        spentUntil: spentUntil.value,
        accountBlock: sendBlockOf(view.servingState.value),
        later: later.value !== undefined,
    }));
    const intent = computed(() => sendIntentOf(situation.value));
    // Whether the press books for the spent account's reopen rather than going now (a send, or an armed edit).
    const waits = computed(() => waitsForReopen(situation.value, intent.value));
    // The time the reader picked, where this press books it: a send (`later`) or an armed edit, which outranks it.
    const booked = computed(() => (intent.value === `later` || intent.value === `edit` ? later.value : undefined));
    // Why Send is refusing, in the user's words; undefined when the press will land.
    const refusal = computed(() => sendRefusal(situation.value));
    const anyway = anywayReadings(situation, refusal, computed(() => degradedNote(view.conversation.value.selection.provider.value)));
    const continueOffer = computed(() => continueOffered(situation.value));
    const goes = computed(() => pressGoes(pickUp.value, view.conversation.value.turn.continuing.value || held.value, paneNow.value));
    const reopen = reopenReadings({ situation, intent, continueOffer, spentUntil, now: paneNow, goes });
    const { reopenPress, reopenShown } = reopen;
    // Nothing to send with is a disabled Send that says why (sendHint), never a press that opens something else.
    const canSend = computed(() => connected.value && sendable(situation.value, intent.value, refusal.value));
    // Everything a press needs: voice and edit intercept before `canSend`.
    const readyToSend = computed(() => connected.value && staged.value && refusal.value === undefined);

    // Continuing says nothing of the person's (a held turn re-runs, or the daemon carries the session on): nothing joins the recall ring.
    const continueTurn = (options?: ContinueOptions): void => {
        if (!host.canDrive.value || !reopen.pressable.value) {
            return;
        }
        void view.continueTurn(options);
        host.pin();
    };

    // How the words in the box are spent, and when (composerSpend.ts).
    const spending = useComposerSpend(host, { planMessage, booked, waits, spentUntil, anyway: anyway.on });
    const { whenThere, follow, spend } = spending;

    const continueAtReopen = reopenContinuation(host, whenThere, spentUntil, reopenPress);
    const { continueLaterOffered, continueLater } = useContinueLater(
        host,
        whenThere,
        pickUp,
        computed(() => continueBookable(situation.value)),
    );
    // On an empty box over a held turn that goes by itself, the button is that turn's time, and the way to change it.
    const appointed = computed(() => (continueVisible(situation.value) ? appointment.value?.booking : undefined));
    const retimes = computed(() => continueLaterOffered.value && (appointed.value !== undefined || reopenShown.value === `armed`));
    const scheduled = scheduledPress({ booked: computed(() => booked.value ?? appointed.value), waits, spentUntil, now: paneNow, words, titleOf: host.titleOf });
    const severalStarts = severalPress(view, computed(() => (scheduled.scheduledKind.value === `picked` ? scheduled.scheduledWhen.value : undefined)), paneNow);
    // Each start of several goes when its own account has room, so no one of them's reopen speaks for the press.
    const ownReopen = <T>(shown: Readonly<Ref<T | undefined>>) =>
        computed(() => (severalStarts.several.value && scheduled.scheduledKind.value === `reopen` ? undefined : shown.value));
    // The two things a bare press over a stopped turn does (barePressOf).
    const bareWays = { now: continueTurn, reopen: continueAtReopen };

    // Awaited, unlike a send: a refused place has no queue to fall into, so the words stay in the box.
    const placeDraft = async (chat: Conversation, heldBack: boolean): Promise<void> => {
        const text = chat.draft.value.trim();
        if (!(await chat.transcript.placeAsAgent(text))) {
            return;
        }
        // The warmed transcript cache now ends one row early: the same signal a settled turn sends.
        invalidateAgentTranscript(chat.conversationId, chat.box.value);
        history.value?.record(text);
        // Speaking as the agent is a deliberate act each time.
        voiceAgent.value = false;
        follow(chat);
        // Words typed while it was out stay.
        if (chat.draft.value.trim() === text) {
            spending.settle(chat, heldBack);
        }
    };

    const { approvePlan, keepPlanning } = planAnswers(host, planMessage, spending.answerPlan);

    const askAnswer = useAskAnswer(host, askMessage, spending);

    // The presses that never reach the ordinary send: words placed as the agent's, the card above answered, and an armed
    // edit, which goes as a message does, booked or now: only its rewind, which the press confirms, never waits.
    const intercepts = {
        place: (): void => {
            const chat = view.conversation.value;
            whenThere(chat, true, (heldBack) => void placeDraft(chat, heldBack));
        },
        answer: askAnswer.answer,
        edit: (now: boolean): void => spend(now, true),
    } satisfies Record<`place` | `answer` | `edit`, (now: boolean) => void>;

    // Place, edit and answer intercept and always return, since falling through with an empty box would misfire as
    // Continue or an appended send; then the run-through badge, then `canSend` for what's left. `now` skips the
    // scheduling: a caller that just made room itself (a reset claimed, an account switched).
    const submit = (options: { readonly now?: boolean } = {}): void => {
        host.runThrough.clearFailures();
        if (!host.canDrive.value) {
            return;
        }
        const press = intent.value;
        if (press === `place` || press === `answer` || press === `edit`) {
            if (readyToSend.value) {
                intercepts[press](options.now === true);
            }
            return;
        }
        // A run starts from this pane's own badge, so one held goes as the same press made again here; where the pane has
        // moved to another chat by then, the words stay in their box.
        if (host.away.value && host.runThrough.armed.value) {
            const chat = view.conversation.value;
            chat.held.hold(() => {
                if (view.conversation.value === chat) {
                    submit(options);
                }
            });
            return;
        }
        if (host.runThrough.claimSend()) {
            return;
        }
        // Nothing to send WITH: the draft stays, so the sentence already written is what the model answers once there is
        // one, and the press points at the way to one rather than opening anything.
        if (!connected.value) {
            host.nudgeConnect();
            return;
        }
        // Nothing typed and a turn left hanging means Continue, the strip's own press by keyboard ("Enter to continue"): it
        // does exactly what that button does, so it leaves the strip's answer alone. A caller that just made room itself
        // (`now`: a reset claimed, an account switched) continues now, ahead of a spent reading the usage feed has not
        // caught up with.
        // On a spent account the same bare press continues at the reopen, as the time-labelled button it sits beside says
        // ("Enter to continue at 02:00"), rather than now, where it would be refused before anything ran.
        const bare = barePressOf(continueOffer.value, reopenPress.value, options.now === true, refusal.value);
        if (bare !== undefined) {
            bareWays[bare]();
            return;
        }
        if (!canSend.value) {
            return;
        }
        spend(options.now === true);
    };

    return {
        intent,
        // The press sends the reply to the question over the box, a card's or the last reply's, and says so. A time on it, or
        // what else the box is armed for, says more.
        replies: computed(() => intent.value === `answer` || (intent.value === `idle` && host.dockAnswer?.replies.value === true)),
        waits,
        // Whether a time the reader picks may book this press (the send's caret): any press that starts or joins a turn.
        bookable: computed(() => bookable(intent.value)),
        ...scheduled,
        scheduledLabel: ownReopen(scheduled.scheduledLabel),
        scheduledKind: ownReopen(scheduled.scheduledKind),
        starts: severalStarts.starts,
        retimes,
        // Whether the strip over the box says the held turn's own time, so the transcript's foot does not say it again.
        appointed: computed(() => appointed.value !== undefined),
        refusal,
        statusBlock: anyway.statusBlock,
        anyway: anyway.on,
        continueOffer,
        canSend,
        continueTurn,
        continueLaterOffered,
        continueLater,
        // The strip says what happened; the offer is the press, sharing one predicate.
        continueStrip: computed(() => continueVisible(situation.value)),
        // When the account the press runs on reopens (ms), while it reads spent: the wall the strip names beside its ending.
        spentUntil,
        pickUpPressable: reopen.pressable,
        atReopen: reopen.atReopen,
        continueKeyHint: reopen.keyHint,
        continueName: reopen.name,
        // Typed text always has somewhere to go mid-turn, but an empty box has none, so Stop (never over a resume, which runs
        // nothing to end) takes the slot until the first keystroke; gated on `staged`, so a refused send keeps its hint.
        sendShown: computed(() => !stoppable.value || staged.value),
        composerPlaceholder: computed(() => {
            const plain = words.value.plain === true;
            // Nothing to send with: the box still takes the task, without naming a vendor nobody chose.
            if (connected.value) {
                const invite = host.dockAnswer?.invite.value;
                return invite !== undefined && !staged.value && (intent.value === `idle` || intent.value === `scheduled` || intent.value === `parked`)
                    ? invite
                    : placeholderFor(severalStarts.several.value && intent.value === `scheduled` ? `idle` : intent.value, words.value);
            }
            return words.value.invite ?? (plain ? t(`chat.composerIntent.plain.placeholderIdle`) : unconnectedPlaceholder());
        }),
        sendHint: computed((): TooltipValue => {
            if (held.value) {
                return t(`chat.chatPane.goesWhenAnswers`);
            }
            // Why the press is greyed with nothing to send with, as the one fix; the draft waits.
            if (!connected.value) {
                return unconnectedHint(anyProviderReady(), providerWithheld(view.conversation.value.selection.provider.value));
            }
            // A refusal's sentence is the status line's; the greyed button names it.
            const refused = sendRefusalTitle(situation.value);
            if (refused !== undefined) {
                return { title: refused, tone: `warning` };
            }
            if (retimes.value) {
                return { title: t(`chat.sendLater.reschedule`), rows: [{ label: t(`chat.composerIntent.sendsAt`), value: scheduled.scheduledWhen.value ?? `` }] };
            }
            // An empty box over a stopped turn: the time-labelled press continues it then.
            const shown = reopenShown.value;
            const hint = severalStarts.several.value ? severalStarts.hint.value : anyway.hint.value ?? (shown === undefined ? sendHintFor(intent.value, words.value) : reopenHintFor(shown, words.value));
            return host.away.value && canSend.value ? whenAnswers(hint, t(`chat.chatPane.goesWhenAnswers`)) : hint;
        }),
        ...stopPress(host, words, awaitingDecision),
        submit,
        answerWith: askAnswer.answerWith,
        // A press made here waits for the sandbox, its words still in the box, and what lets go of it.
        held,
        dropHeld: (): void => view.conversation.value.held.drop(),
        approvePlan,
        keepPlanning,
        freshAgent: useFreshAgentSend({ view, history, intent, refusal }),
    };
};
