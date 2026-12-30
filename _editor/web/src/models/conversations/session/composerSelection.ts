import { capabilitiesOf, clampMode, fastAllowed, loopLabel, loopOf, providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import type { AgentHarness, AgentProvider, PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import type { AccountState, ResumeRouting } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { SPENT_UTILIZATION } from "@intentic/sandbox-contract/models/plan-pools";
import { t } from "@intentic/ui/i18n";
import { computed, shallowRef } from "vue";
import { providerAccounts } from "../../providers/providerAccounts";
import { modelLabelFor, providerModels } from "../../providers/providerCatalog";
import { sendBlockOf } from "../../providers/sendAvailability";
import type { SandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { daemonRecordsSwitches } from "../../../client/sandbox/daemon/recordedSwitches";
import { PickTeller } from "./picks/pickTeller";
import { runServing, spentUntilOf } from "../accounts/runServing";
import { modelOnKeySignIn } from "../endings/sameModelElsewhere";
import { runningHarness } from "../../providers/access";
import { clampEffort, ownsReasoning, thinkingInForce } from "../../providers/effortScale";
import { capabilitiesHere } from "../computer/computerRuntime";
import { rememberedHarnessFor, rememberedModelFor, rememberedProviderFor, rememberHarness, rememberPick, turnDefaults } from "../run/turnDefaults";
import { accountIntent, readsAsContinuing, type SessionRef, type TurnSettings } from "../run/turnRequest";
import type { Conversation } from "./conversation";
import {
    accountOf,
    ECHOED_PICKS,
    onRecord,
    type PickAction,
    type PickEffects,
    type PickWorld,
    type PlacedSend,
    reduceSelection,
    type Selection,
    sentModelOf,
    type SentTurn,
    type SharedPicks,
    sharedPicksOf,
    UNPICKED,
} from "./selectionReducer";
import type { TranscriptView } from "./transcriptView";
import type { TurnClient } from "./turnClient";
import { formatRemaining, formatReset, isStale, modelAllowance, usageStatusFor } from "../../providers/usage/usageStatus";

// A conversation's selection as the composer binds it: the value `reduceSelection` moves, read one pick at a time, and
// the one "switched" divider a change of it owes the transcript. Which picks a switch retires is the reducer's rule;
// what the divider says is the pure functions below; this class only carries out what a pick asks of the world.

// Which part of a switch retires the session, named as the reader picked it: another provider, another account on the
// same one, or another loop for the same account.
export type SegmentSwitch = `provider` | `account` | `loop`;

// Where a switch is measured from: what the chat has done so far and what the selection now is.
export interface SwitchPoint {
    // Anything has happened on this chat: a row on screen, or a session held.
    readonly started: boolean;
    // The held session still reads as matching the selection, so the next turn should resume it: the divider's words
    // only, since which session a turn goes on in is the daemon's to say.
    readonly resumes: boolean;
    // What the selection changed that the held session cannot carry; read only once it no longer resumes.
    readonly segment: SegmentSwitch;
    // The provider as the picker heads its list (Claude Code, Codex): the name the placeholder and the list both use.
    readonly providerLabel: string;
    // The account the next turn runs on, by its row's name in the picker; undefined when no row names it.
    readonly accountLabel: string | undefined;
    // The loop the next turn runs through, as the Run through menu names it.
    readonly loopLabel: string;
    // The model the last sent turn went out under; undefined before any, or once the segment was cut.
    readonly sentModel: string | undefined;
    readonly model: string;
    readonly modelLabel: string;
    // Whose allowance the model spends, when the plan meters it separately (` · 5h 87% used`), else empty.
    readonly allowance: string;
    // A person's messages already waiting in the queue (held, or booked for later). Each carries the provider and model
    // it was written under and goes out on them by itself, unless the pick moves it (`follows`).
    readonly waiting: number;
    // The sandbox moves waiting messages onto a provider, loop or model pick (agent.queueReroute); an older one leaves
    // them on theirs, and only a press that sends them now sends them on the new pick.
    readonly follows: boolean;
}

// Said under a switch while messages wait, since the divider sits right above them and its "your next message" would
// otherwise read as leaving them out, or as covering them where they keep their own pick. An account switch always
// takes them along: the daemon moves the conversation's waiting words with it (switchAccount).
const waitingNote = (point: SwitchPoint, moved: boolean): string => {
    if (point.waiting === 0) {
        return ``;
    }
    const note = moved
        ? t(`chat.composerSelection.waitingFollow`, { count: point.waiting }, point.waiting)
        : t(`chat.composerSelection.waitingKeepTheirs`, { count: point.waiting }, point.waiting);
    return ` ${note}`;
};

// The words for what the switch did to the session: a provider or loop switch retires it, an account switch carries it
// (the daemon's switchAccount). An account the picker has no row for is said as its provider, as before.
const segmentWords = (point: SwitchPoint): string => {
    if (point.segment === `account` && point.accountLabel !== undefined) {
        return `${t(`chat.composerSelection.switchedAccount`, { account: point.accountLabel })}${waitingNote(point, true)}`;
    }
    if (point.segment === `loop`) {
        return `${t(`chat.composerSelection.switchedLoop`, { loop: point.loopLabel })}${waitingNote(point, point.follows)}`;
    }
    return `${t(`chat.composerSelection.switchedProvider`, { provider: point.providerLabel })}${waitingNote(point, point.follows)}`;
};

// A provider or harness switch retires the session, and an account switch carries it to the other account; unconditional
// about what carries over, since that is the daemon's own record, not what this window happens to have painted. It names
// the part that changed: an account switch said as "Switched to Claude" named the provider the chat was already on.
export const segmentSwitchText = (point: SwitchPoint): string | undefined => (!point.started || point.resumes ? undefined : segmentWords(point));

// A model swap keeps the session and still costs something: it re-reads the whole conversation on a cold cache.
// Nothing sent yet on this segment, or the pick back where the last turn left it, says nothing.
export const modelSwitchText = (point: SwitchPoint): string | undefined =>
    point.sentModel === undefined || point.sentModel === point.model
        ? undefined
        : `${t(`chat.composerSelection.switchedModel`, { model: point.modelLabel })}${point.allowance}${waitingNote(point, point.follows)}`;

// What the selection moved off the held session: its provider first, then its account, else the loop, which is the only
// other thing readsAsContinuing weighs. No session at all is a provider's first segment, said as the provider.
const segmentOf = (session: SessionRef | undefined, next: { readonly provider: AgentProvider; readonly account: string | undefined }): SegmentSwitch => {
    if (session === undefined || session.provider !== next.provider) {
        return `provider`;
    }
    return next.account !== undefined && next.account !== session.account ? `account` : `loop`;
};

// The pending divider's words while settings change; undefined retracts it.
const switchNoticeText = (point: SwitchPoint): string | undefined => segmentSwitchText(point) ?? modelSwitchText(point);

// The divider a turn's settle owes for switches made while it ran; a segment switch counts only when one was made,
// since a sessionless provider would otherwise always look switched.
const midTurnSwitchText = (point: SwitchPoint, switchedMidTurn: boolean): string | undefined =>
    (switchedMidTurn ? segmentSwitchText(point) : undefined) ?? modelSwitchText(point);

// What a selection reads and writes of the conversation around it.
type SelectionHost = Pick<
    Conversation,
    "conversationId" | "error" | "session" | "registered" | "activeModel" | "contextUsage" | "fastMode" | "box" | "peek" | "queue"
> & {
    readonly transcript: Pick<TranscriptView, "messages" | "notice" | "rewordNotice" | "write">;
    readonly turn: Pick<TurnClient, "streaming" | "generating" | "unspent" | "moveTurn">;
};

export class ComposerSelection {
    // The selection, whole; `apply` is the one thing that replaces it.
    readonly state = shallowRef<Selection>(UNPICKED);
    // A deliberate routing pick in this chat also answers where a kept request should run. A freshly opened chat's
    // seeded defaults do not: a kept request may have been started by an automation on its own model.
    readonly routingPicked = shallowRef(false);
    // The picks as the last one made in this window left them, for the other windows holding this chat (pickEcho.ts);
    // a new object per pick, undefined until one is made here.
    readonly echoed = shallowRef<SharedPicks | undefined>();
    // Whether a pick here is what the next new chat starts on. Not while the chat is only one more model another chat's first
    // message will start on (severalStarts.ts): a model picked to compare is no choice of the one to go on with.
    remembers = true;

    // One read per pick, so a surface drawing one of them redraws only when that one moves.
    readonly provider = computed(() => this.state.value.provider);
    // The loop the next turn runs on, which is the pick unless only another of the provider's loops is signed in here.
    readonly harness = computed(() => this.runs(this.state.value.provider, this.state.value.harness));
    readonly account = computed(() => accountOf(this.state.value));
    // The account is a person's pick no turn has run on, so the next turn names it and says so (pickedByHand).
    readonly accountPicked = computed(() => this.state.value.pickedAccount !== undefined);
    // The account is where the sandbox's record already has the chat, so neither a turn nor a pick names it (accountIntent).
    private readonly accountRecorded = computed(() => onRecord(this.state.value));
    readonly model = computed(() => this.state.value.model);
    readonly sentModel = computed(() => sentModelOf(this.state.value));
    readonly modelSeeded = computed(() => this.state.value.modelSeeded);
    readonly movedFrom = computed(() => this.state.value.movedFrom);
    readonly displacedModel = computed(() => this.state.value.displacedModel);
    readonly fast = computed(() => this.state.value.fast);
    // Whether Auto's question is still open on this chat: nothing has gone to the sandbox under it yet. A chat it holds
    // (registered), one with a session, and one whose first message already waits in its queue (booked for later, held)
    // each already has the model it runs on; the reading only ever happens on a chat's first send (chatRoute.ts).
    readonly autoOpen = computed(
        () => !this.host.registered.value && this.host.session.value === undefined && (this.host.queue.value?.items.length ?? 0) === 0,
    );
    // Auto as this chat stands, not as the pick was stored. The pick is seeded from the next new chat's default, so a
    // chat opened from its card after Auto was armed anywhere was drawn on Auto, with its accounts and effort hidden, over
    // a turn that ran (and would run again) on the model it already had.
    readonly auto = computed(() => this.state.value.auto && this.autoOpen.value);
    readonly autoPicked = computed(() => this.state.value.autoPicked);
    readonly actsAs = computed(() => this.state.value.actsAs);
    readonly startIn = computed(() => this.state.value.startIn);
    readonly effortPick = computed(() => this.state.value.effortPick);
    readonly modePick = computed(() => this.state.value.modePick);

    // What this provider/harness pair can actually do (capabilitiesOf), the record the daemon plans the turn against; for
    // an agent on this computer itself, what its harness can do there (computerRuntime.ts).
    readonly capabilities = computed(() => capabilitiesHere(this.provider.value, capabilitiesOf(this.provider.value, this.harness.value)));

    // Whether the running turn can absorb a mid-flight message; used only for wording ("steer" vs "queue").
    readonly steerable = computed(() => this.capabilities.value.steering);

    // Whether the fast control is offered at all (runtime, route, model must all allow it); the pick stays untouched.
    readonly fastOffered = computed(() =>
        fastAllowed(
            this.capabilities.value,
            this.provider.value,
            (providerModels.value[this.provider.value] ?? []).find((option) => option.value === this.model.value)?.badges,
        ),
    );

    // Effort the next turn actually runs at: the pick clamped to what the current provider and model offer on this loop,
    // and none on an agent that owns its reasoning settings (ownsReasoning) or for a pick cleared with `/effort default`,
    // which leaves the tier to the model's own default (or its endpoint's declared one).
    readonly effort = computed<string>(() =>
        ownsReasoning(this.provider.value, this.harness.value) || this.effortPick.value === ``
            ? ``
            : clampEffort(this.effortPick.value, this.provider.value, this.model.value, this.harness.value),
    );

    // Whether the next turn thinks: the pick, but always at the tier that needs it and on a model that cannot be told not to.
    readonly thinkingPick = computed(() => this.state.value.thinking);
    readonly thinking = computed<boolean>(
        () => thinkingInForce(this.provider.value, this.model.value, this.effort.value, this.thinkingPick.value) !== false,
    );

    // Posture the next turn starts in: the pick clamped to what this conversation's runtime can hold.
    readonly mode = computed<PermissionMode>(() => clampMode(this.modePick.value, this.capabilities.value));

    // The account the chat is on and its verdict for this selection's model (runServing), the reading every press that
    // starts an agent shares, so the composer's Send and a run button cannot judge one model differently. Whether the
    // account was picked by hand or is the daemon's record has no part in it: what the picker marks is what this says.
    private readonly serving = computed(() =>
        runServing({
            provider: this.provider.value,
            harness: this.harness.value,
            model: this.model.value,
            account: this.account.value,
        }),
    );

    // The account the next turn runs on, the row the picker marks (runServing.ts, one answer for both). Undefined for a
    // subscription.
    readonly servingAccount = computed(() => this.serving.value.account);

    // That account's verdict, or a subscription pool's: what the composer reads to know a press would only meet a spent
    // allowance (composerIntent's `scheduled`).
    readonly servingState = computed<AccountState | undefined>(() => this.serving.value.state);

    // The account whose allowance the next turn spends, a subscription's included: what its resets are read off.
    readonly payer = computed(() => this.serving.value.payer);

    // Who the next turn goes on, as the sandbox is told it (pickTeller.ts): the runtime, model and effort the composer
    // holds, and the account only where a send would name one (accountIntent), else the daemon's.
    readonly followRouting = computed((): ResumeRouting => {
        const { provider, model } = this.state.value;
        const named = accountIntent(
            { agent: provider, account: this.account.value, accountPicked: this.accountPicked.value, accountRecorded: this.accountRecorded.value },
            { registered: true, session: this.host.session.value },
        );
        const effort = this.effort.value;
        const routing: ResumeRouting = { agent: provider, harness: this.harness.value };
        if (model !== ``) {
            routing.model = model;
        }
        if (effort !== ``) {
            routing.effort = effort;
        }
        if (named !== undefined) {
            routing.account = named;
        }
        return routing;
    });

    // The one unsent "switched" divider notice, upserted/removed as settings toggle, frozen by the next send.
    private pendingSwitchNoticeId: number | undefined;

    // Where the turn this window opened last left from, for one called back before it was sent: what a switch was measured
    // against, and the account pick the turn spent. Until that turn settles.
    private before: { readonly sent: SentTurn | undefined; readonly spent?: string } | undefined;

    // What the last send put a chat on auto onto an account from (selectionReducer.ts placedOn); undefined for one that did not.
    private placed: PlacedSend | undefined;

    // Tells the sandbox each pick made here (agent.pick).
    readonly teller: PickTeller;

    // What an untouched chat starts on: the last deliberate pick, resolved against what this sandbox can run.
    constructor(
        private readonly host: SelectionHost,
        rpc?: Pick<SandboxRpc, "agent">,
    ) {
        this.teller = new PickTeller(host, () => this.followRouting.value, rpc);
        this.apply({ kind: `seed` });
    }

    // Another sandbox's sign-ins are not this window's to read, so its chat keeps the loop it names.
    private runs(provider: AgentProvider, harness: AgentHarness): AgentHarness {
        return this.host.box.value === undefined ? runningHarness(provider, harness) : harness;
    }

    // The one way the selection changes: the reducer decides, and what the pick asks of the world beyond it happens here.
    apply(action: PickAction): void {
        // What the send going out now actually does, read before `sent` moves the swap baseline onto it: the divider it
        // freezes must say this, however the picks got where they are.
        const sending = action.kind === `sent` ? { text: switchNoticeText(this.switchPoint()) } : undefined;
        const previous = this.state.value;
        const { selection, effects } = reduceSelection(previous, action, this.world());
        this.state.value = selection;
        this.keepBefore(action, previous, selection);
        if (ECHOED_PICKS.has(action.kind) && selection !== previous) {
            this.echoed.value = sharedPicksOf(selection);
        }
        // Restored per-chat picks still answer a re-run after a reload; constructor defaults alone do not.
        if (action.kind === `set` && (`provider` in action.picks || `model` in action.picks || `harness` in action.picks)) {
            this.routingPicked.value = true;
        }
        if (this.remembers) {
            this.remember(effects);
        }
        this.settleHost(effects);
        this.carryOut(action, effects, selection);
        this.divide(effects.divider, sending);
    }

    // What the chat showed of the picks before these, let go.
    private settleHost(effects: PickEffects): void {
        if (effects.kept === true) {
            this.host.peek.value = false;
        }
        if (effects.segmentCut === true) {
            this.host.activeModel.value = null;
            this.host.contextUsage.value = undefined;
        }
        if (effects.fastStale === true) {
            this.host.fastMode.value = undefined;
        }
    }

    // What the pick asks of the conversation and the sandbox.
    private carryOut(action: PickAction, effects: PickEffects, { pickedAccount }: Selection): void {
        if (effects.session !== undefined) {
            this.host.session.value = effects.session;
        }
        if (effects.tell === true) {
            // An account says who pays, not what runs: a kept request keeps the model it was started on.
            this.routingPicked.value = this.routingPicked.value || action.kind !== `selectAccount`;
            // A turn still being prepared moves onto the pick, and the sandbox is told it by that (agent.rerouteTurn).
            if (!this.host.turn.moveTurn()) {
                this.teller.tell(pickedAccount);
            }
        }
        if (action.kind === `settled`) {
            this.teller.settled(pickedAccount);
        }
    }

    /** The turn this window sent was called back before anything of it left: the picks stand as they did before it went. */
    unsend(): void {
        const { before } = this;
        if (before === undefined) {
            return;
        }
        this.before = undefined;
        this.apply({ kind: `calledBack`, sent: before.sent, spent: before.spent });
    }

    /** The sandbox never took the turn this window sent (refused at the door, stopped before it answered): as if it had not gone. */
    neverTaken(): void {
        this.unsend();
        this.unplace();
    }

    /** The sandbox has nothing of this chat: a send that put it on an account no longer holds it there. */
    unplace(): void {
        const { placed } = this;
        this.placed = undefined;
        if (placed !== undefined) {
            this.apply({ kind: `unplaced`, placed });
        }
    }

    private keepBefore(action: PickAction, was: Selection, is: Selection): void {
        if (action.kind === `sent`) {
            this.before = { sent: was.sent };
            this.placed = is.account === was.account ? undefined : { provider: was.provider, recorded: was.recorded };
        } else if (action.kind === `settled`) {
            this.before = undefined;
        } else if (this.before !== undefined && was.pickedAccount !== undefined && is.pickedAccount === undefined && is.account === was.pickedAccount) {
            this.before = { ...this.before, spent: was.pickedAccount };
        }
    }

    // Turn settings a message sends under: this selection as it stands at delivery, not at typing time, which spends the
    // one-turn Auto mark (it belongs to the turn the judge decided, and the next one on the same model is the user's). A
    // hand pick of an account rides along (`accountPicked`) and stands until a turn naming it starts (`accountTaken`).
    // `insist` is a press that goes now on the account it was shown on, past a spent or blocked reading of it (Try now,
    // Continue, a waiting message's Send now): the account is then named as a hand pick is, so the daemon tries it.
    // Left unnamed, the daemon would move the turn to another account with room, one no surface had shown.
    turnSettings({ insist = false }: { readonly insist?: boolean } = {}): TurnSettings {
        const { state } = this;
        const tried = insist ? this.readPast() : undefined;
        const settings: TurnSettings = {
            agent: state.value.provider,
            harness: this.harness.value,
            account: tried ?? this.sentAccount(),
            actsAs: state.value.actsAs,
            startIn: state.value.startIn,
            model: state.value.model,
            effort: this.effort.value,
            thinking: this.thinking.value,
            // The pick AND the offer: a toggle left on must not ride to a model that doesn't publish fast mode.
            fast: state.value.fast && this.fastOffered.value,
            ...(state.value.autoPicked ? { autoPicked: true } : {}),
            accountPicked: tried !== undefined || this.accountPicked.value,
            ...(this.accountRecorded.value ? { accountRecorded: true } : {}),
        };
        this.apply({ kind: `settingsTaken` });
        return settings;
    }

    // The account shown where its reading stands in a press's way; undefined where it has room, nothing measured it, or
    // it is only this window's guess (`provisional`), which no turn is held to.
    private readPast(): string | undefined {
        const { account, state } = this.serving.value;
        const inTheWay = spentUntilOf(state, Date.now()) !== undefined || sendBlockOf(state) !== undefined;
        return inTheWay && account?.provisional !== true ? account?.id : undefined;
    }

    /* WHERE THE TURN GOING OUT NOW RUNS IS WHERE THE PICKER SHOWED IT RUNNING. On a chat the daemon holds no record of,
       a selection on auto names the account the picker ticks (servingAccount, by the daemon's own rule over the same
       facts), rather than leaving the daemon to place it again a moment later on readings refreshed in between. Before
       2026-11-15 the first turn named none: the picker ticked one account as "Auto" and the daemon ran the turn on
       another, and a person saw which only after it ran. The chat then stays on the account its send named
       (selectionReducer.ts placedOn). Once a turn has run the conversation's record holds the account, and a turn naming
       none runs there; the daemon's own rules may still move one nobody pressed for, or one
       whose account it learnt is spent before this window did, each said in the chat as it happens: so
       only a turn nothing went out before on this provider is placed here (`sentModel`),
       on a chat with no record (nothing registered, no session held: a session from the history menu is resumed on its
       own account) or one moving off its session's provider. A press on words already sent (a held turn's resume) is
       the daemon's to route, as before. The account ticked is the daemon's own answer where it gives one
       (daemonPlacement.ts); a tick this window only predicted while that answer is on its way (`provisional`) is not
       named, and the daemon places the turn by the very pick the answer would have shown (2026-11-19). */
    private sentAccount(): string | undefined {
        const held = this.account.value;
        const session = this.host.session.value;
        const unplaced = this.sentModel.value === undefined && (session === undefined ? !this.host.registered.value : session.provider !== this.provider.value);
        const shown = this.servingAccount.value;
        return held ?? (unplaced && shown?.provisional !== true ? shown?.id : undefined);
    }

    // What the reducer may read of the world, as it stands at this pick.
    private world(): PickWorld {
        return {
            streaming: this.host.turn.streaming.value,
            generating: this.host.turn.generating.value,
            unspent: this.host.turn.unspent.value,
            session: this.host.session.value,
            local: this.host.box.value === undefined,
            rememberedModel: rememberedModelFor,
            rememberedHarness: rememberedHarnessFor,
            runningHarness: (provider, harness) => this.runs(provider, harness),
            modelOnKeySignIn,
            defaults: () => {
                const provider = rememberedProviderFor();
                return {
                    provider,
                    picked: turnDefaults.provider.value,
                    harness: rememberedHarnessFor(provider),
                    effort: turnDefaults.effort.value,
                    thinking: turnDefaults.thinking.value,
                    auto: turnDefaults.auto.value,
                };
            },
        };
    }

    // The next new chat's defaults, as a pick leaves them.
    private remember({ remember, defaults = {} }: PickEffects): void {
        if (remember !== undefined) {
            rememberPick(remember);
        }
        if (defaults.effort !== undefined) {
            turnDefaults.effort.value = defaults.effort;
        }
        if (defaults.thinking !== undefined) {
            turnDefaults.thinking.value = defaults.thinking;
        }
        if (defaults.auto !== undefined) {
            turnDefaults.auto.value = defaults.auto;
        }
        if (defaults.harness !== undefined) {
            rememberHarness(defaults.harness.provider, defaults.harness.harness);
        }
    }

    // What a pick does to the pending divider. `sending` is what a send's freeze actually does (apply).
    private divide(divider: PickEffects["divider"], sending: { readonly text: string | undefined } | undefined): void {
        if (divider === `refresh`) {
            this.refreshSwitchNotice();
        } else if (divider === `freeze`) {
            this.sealSwitchNotice(sending);
        } else if (divider !== undefined) {
            this.noticeMidTurnSwitch(divider.settle);
        }
    }

    // The settle's half: switches made while the turn ran, asked in the order that keeps them to one line.
    private noticeMidTurnSwitch(segmentSwitched: boolean): void {
        const text = midTurnSwitchText(this.switchPoint(), segmentSwitched);
        if (text !== undefined && this.pendingSwitchNoticeId === undefined) {
            this.pendingSwitchNoticeId = this.host.transcript.notice(text, `upcoming`);
        }
    }

    // A turn went out: the pending divider becomes history, said as what that turn did. A person's send measures it again
    // (`sending`), since the divider was drawn whenever the picks last moved and may say a switch this send does not make
    // (picks written back by a path that draws nothing); a re-run the daemon routes keeps the words it was drawn with.
    private sealSwitchNotice(sending: { readonly text: string | undefined } | undefined): void {
        const noticeId = this.pendingSwitchNoticeId;
        if (noticeId === undefined) {
            return;
        }
        // Nothing to say (the send makes no switch), or the record says it itself, beside the message, in every window and
        // after every reload: the line drawn here was only ever the preview.
        if ((sending !== undefined && sending.text === undefined) || (this.host.box.value === undefined && daemonRecordsSwitches())) {
            this.dropSwitchNotice();
            return;
        }
        this.pendingSwitchNoticeId = undefined;
        this.host.transcript.write((state) => ({
            ...state,
            messages: state.messages.map((message) => {
                if (message.id !== noticeId) {
                    return message;
                }
                const { upcoming: _sent, ...sealed } = message;
                return sending?.text === undefined ? sealed : { ...sealed, text: sending.text };
            }),
        }));
    }

    // Where the selection stands against what the chat has done, for the divider's words.
    private switchPoint(): SwitchPoint {
        const session = this.host.session.value;
        const provider = this.provider.value;
        const account = this.account.value;
        const next = { agent: provider, account, harness: this.harness.value };
        // The last send, while no session the daemon named since has replaced the one it left.
        const last = this.state.value.sent;
        const sent = last !== undefined && last.over === session ? { id: session?.id ?? ``, ...last } : undefined;
        const model = { id: this.model.value, label: modelLabelFor(provider, this.model.value) };
        return {
            started: this.host.transcript.messages.value.length > 0 || session !== undefined,
            // Back on the held session (a send the daemon turned away), or still where the last send went: no switch.
            resumes: readsAsContinuing(session, next) || readsAsContinuing(sent, next),
            segment: segmentOf(sent?.provider === provider ? sent : session, { provider, account }),
            // The picker's own heading for the provider, which is also what the composer's placeholder says ("Ask Codex…"):
            // the account-tab name ("ChatGPT") here made one switch read as three different products.
            providerLabel: providerLabel(provider),
            accountLabel: account === undefined ? undefined : (providerAccounts.value[provider] ?? []).find((entry) => entry.id === account)?.label,
            loopLabel: loopLabel(provider, loopOf(provider, this.harness.value)),
            sentModel: this.sentModel.value,
            model: model.id,
            modelLabel: model.label,
            allowance: this.allowanceNote(model),
            // A person's words only: the daemon runs those on the routing they were queued with, where the sandbox's and
            // an agent's own messages take the conversation's current one (turn-admission.ts turnOf).
            waiting: (this.host.queue.value?.items ?? []).filter((item) => item.voice === `person` && item.continues !== true).length,
            follows: supportsRoute(`agent.queueReroute`),
        };
    }

    // Whose allowance the new model spends, when the plan meters it separately and this sandbox has a reading for it.
    // The at-most mark rides along since a stale reading can only have been spent further; the reset date shows once the pool is spent.
    private allowanceNote(model: { readonly id: string; readonly label: string }): string {
        const usage = usageStatusFor(this.provider.value, this.account.value, model);
        const allowance = modelAllowance(usage, model);
        if (usage === undefined || allowance === undefined) {
            return ``;
        }
        const resetsAt = allowance.percent >= SPENT_UTILIZATION ? allowance.resetsAt : undefined;
        return ` · ${allowance.name} ${formatRemaining(allowance.percent, isStale(usage))}${
            resetsAt === undefined ? `` : `, ${t(`chat.composerSelection.resets`, { when: formatReset(resetsAt) })}`
        }`;
    }

    // The pending divider again, once a read of the transcript has painted its rows: a chat closed and opened again keeps
    // its pick with its tab, but the divider was only ever a row in this window's transcript, so the chat came back on
    // another provider with nothing saying its next message starts a fresh session. Measured only against a session the
    // chat holds: without one every chat on a sessionless provider would read as switched.
    reassertSwitchNotice(): void {
        const noticeId = this.pendingSwitchNoticeId;
        if (noticeId !== undefined && this.host.transcript.messages.value.some((message) => message.id === noticeId)) {
            return;
        }
        this.pendingSwitchNoticeId = undefined;
        if (this.host.session.value !== undefined) {
            this.refreshSwitchNotice();
        }
    }

    // Retract the pending "switched" divider: the change it announced is no longer what the next send does.
    private dropSwitchNotice(): void {
        const noticeId = this.pendingSwitchNoticeId;
        if (noticeId === undefined) {
            return;
        }
        this.host.transcript.write((state) => ({ ...state, messages: state.messages.filter((message) => message.id !== noticeId) }));
        this.pendingSwitchNoticeId = undefined;
    }

    // Upsert/remove the one pending "switched" divider as settings change; a send freezes it at the segment cut.
    // Waits mid-stream: the transcript's tail belongs to the turn being typed into it.
    private refreshSwitchNotice(): void {
        if (this.host.turn.streaming.value) {
            return;
        }
        const point = this.switchPoint();
        const text = switchNoticeText(point);
        if (text === undefined) {
            this.dropSwitchNotice();
            return;
        }
        // A divider for a move to another account, provider or loop is marked as one, since it ends the refusals above it
        // (chatIncidents.ts); one whose mark would change is drawn again rather than reworded under the wrong mark.
        const moves = segmentSwitchText(point) !== undefined;
        const noticeId = this.pendingSwitchNoticeId;
        const standing = noticeId === undefined ? undefined : this.host.transcript.messages.value.find((message) => message.id === noticeId);
        if (noticeId !== undefined && (standing?.switched === true) === moves) {
            this.host.transcript.rewordNotice(noticeId, text);
            return;
        }
        this.dropSwitchNotice();
        this.pendingSwitchNoticeId = this.host.transcript.notice(text, `upcoming`, moves ? { switched: true } : undefined);
    }
}
