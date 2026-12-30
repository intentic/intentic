import { effortWithoutThinking, sendableThinking } from "@intentic/sandbox-contract/models/agent-catalog";
import type { AgentHarness, AgentProvider, ModelPin, PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { isAutoPick } from "../accounts/modelPickerState";
import { startingMode, type TurnPick } from "../run/turnDefaults";
import type { SessionRef } from "../run/turnRequest";

// What a conversation's next turn runs on, as one value and one pure function: `reduceSelection` takes the selection, a
// pick and the facts the pick reads, and returns the next selection with what it asks of the world (PickEffects),
// which ComposerSelection carries out. Nothing here reads a module, a ref or a clock.

/** The last turn sent from this window: where it went, and the session the chat held as it left. */
export interface SentTurn {
    readonly provider: AgentProvider;
    readonly harness: AgentHarness;
    readonly account: string | undefined;
    // The model it was sent under, not the reported one; undefined for a held turn re-run before anything was sent here.
    readonly model: string | undefined;
    // Until the daemon names the session this turn opened (its session frame replaces the ref), the turn is what the chat
    // last did, not the older session: a Continue onto Codex off a Claude session still held the Claude ref while it
    // waited on the daemon, and the divider the send had just frozen was drawn again under it (2026-10-28,
    // clear-spruce-vrbd).
    readonly over: SessionRef | undefined;
}

/** What a conversation runs on as the sandbox's record has it: what its card names, on every board. No account while the sandbox has not placed it. */
export type RecordedRun = Pick<SessionRef, "provider" | "account">;

/** What the sandbox holds of a person's pick, until a turn begins on it (AgentSummary.picked). */
export type HeldPick = NonNullable<AgentSummary["picked"]>;

// Every pick the next turn runs under, plus the two facts a "switched" divider is measured by.
export interface Selection {
    readonly provider: AgentProvider;
    readonly harness: AgentHarness;
    // Where the conversation runs, as the daemon reports it (bindSession) or as a tab, a route or a card wrote it.
    // Undefined is auto: never a seeded guess, so a fresh chat's first turn is placed by the daemon's serviceability pick,
    // and from the press on it is the account that turn named (`sent`), or the one the sandbox put it on (`recordHeard`).
    readonly account: string | undefined;
    // Where the sandbox's record last stood, as this window sent it there or heard it off the card. It decides nothing of
    // what is shown (`account` does); it tells an account the sandbox already has the conversation on, which a turn does not
    // name back to it (accountIntent), from one written here for the next turn.
    readonly recorded: RecordedRun | undefined;
    // The account a person picked by hand, while no turn has run on it. It stands over `account` (accountOf) and is kept
    // apart from it, so a report of where the conversation RAN (the parked turn the pick was made under, a record read
    // before the pick reached the sandbox) never takes it back. Every turn and press names it until one starts
    // (accountIntent), even where `account` is the same: picking a refused account again is an attempt on it. Spent when a
    // turn naming it starts (`accountTaken`), or when the daemon reports a new session on it.
    readonly pickedAccount: string | undefined;
    readonly model: string;
    // `model` is this browser's remembered pick resolved at the moment the chat was seeded (or pointed at a provider),
    // not anyone's choice for this chat. Read before a catalog has answered, that resolution is the stored pick as it
    // stands (or the compile-time floor's head, which said claude-opus-5 long after Opus 5.5 shipped), so the catalog's
    // arrival re-resolves it (reseatModel) until a model is named here or a turn goes out.
    readonly modelSeeded: boolean;
    // Provider/model the app moved this chat FROM when it couldn't run there; cleared by restoreProvider or a pick.
    readonly movedFrom: TurnPick | undefined;
    // Model the app moved this chat OFF because its provider stopped offering that id, owed back when the catalog lists
    // it again (restoreModel). Same provider, so it is not a `movedFrom`; cleared by any pick of the user's own.
    readonly displacedModel: string | undefined;
    readonly thinking: boolean;
    // Fast speed for this chat's turns; never seeded from the defaults, since fast mode costs more.
    readonly fast: boolean;
    // On Auto with the model still to be chosen: a model reads the opening message and wears the answer (chatRoute.ts).
    // `provider`/`model` keep their remembered values underneath, which is what runs if the reading never lands.
    readonly auto: boolean;
    // The next turn's model was chosen by Auto's reading; describes ONE turn, spent when that turn takes its settings.
    readonly autoPicked: boolean;
    // Role this chat acts as externally, or undefined for the ordinary chat with every account.
    readonly actsAs: string | undefined;
    // The project the conversation was started under (app/projectScope.ts); sent with the first turn and latched there.
    readonly startIn: string | undefined;
    // Reasoning effort asked for; not always runnable, since the effort scale belongs to the model.
    readonly effortPick: string;
    // The user's permission posture, the composer's own pick.
    readonly modePick: PermissionMode;
    // What a switch is measured against; undefined before anything went out from this window.
    readonly sent: SentTurn | undefined;
    // A switch made while parked on a card, owed a divider it could not get then; the settle draws it.
    readonly switchedMidTurn: boolean;
}

// The picks a caller may set outright; the two divider facts move only with the turns that decide them.
export type Picks = Omit<Selection, "sent" | "switchedMidTurn" | "pickedAccount" | "modelSeeded" | "recorded">;

/** The account the next turn runs on: the person's pick while one stands, else where the conversation runs. */
export const accountOf = (selection: Pick<Selection, "account" | "pickedAccount">): string | undefined => selection.pickedAccount ?? selection.account;

/** Whether the account the next turn runs on is the one the sandbox's record already has the conversation on. */
export const onRecord = (selection: Pick<Selection, "account" | "pickedAccount" | "provider" | "recorded">): boolean =>
    selection.recorded?.provider === selection.provider && selection.recorded.account !== undefined && selection.recorded.account === accountOf(selection);

/** The model the last sent turn went out under, on the provider and loop still picked: what a model swap is measured against. */
export const sentModelOf = ({ sent, provider, harness }: Pick<Selection, "sent" | "provider" | "harness">): string | undefined =>
    sent !== undefined && sent.provider === provider && sent.harness === harness ? sent.model : undefined;

// What every window holding a conversation keeps in step (pickEcho.ts): where its next turn runs, on what, and how. A
// window that is not drawing the chat still holds a copy of it, and a copy left on the picks it was summoned with read
// the record's session against them and drew a switch nobody made (2026-10-28).
export type SharedPicks = Pick<
    Selection,
    "provider" | "harness" | "account" | "model" | "movedFrom" | "displacedModel" | "thinking" | "fast" | "auto" | "effortPick"
>;

// Every key present, an unset one as undefined, so a receiver writing them clears what the sender cleared.
export const sharedPicksOf = (selection: Selection): SharedPicks => ({
    provider: selection.provider,
    harness: selection.harness,
    account: accountOf(selection),
    model: selection.model,
    movedFrom: selection.movedFrom,
    displacedModel: selection.displacedModel,
    thinking: selection.thinking,
    fast: selection.fast,
    auto: selection.auto,
    effortPick: selection.effortPick,
});

// The picks made for this chat in one window, by its person or by a card worn for them, that the other windows must
// hear. Every other change is each window's own reading of facts every window has (a seed, a catalog, a session), or a
// pick written back from elsewhere (`set`), which is how an echo lands and must not echo again.
export const ECHOED_PICKS: ReadonlySet<PickAction["kind"]> = new Set<PickAction["kind"]>([
    `selectProvider`,
    `selectModel`,
    `wearModel`,
    `selectHarness`,
    `selectAccount`,
    `accountMoved`,
    `setEffort`,
    `setThinking`,
    `setFast`,
    `setAuto`,
]);

// What an untouched chat is seeded from: this browser's defaults for the next new chat.
export interface SeedDefaults {
    // The provider the defaults resolve to on this sandbox, and the one the reader last picked, when that differs.
    readonly provider: AgentProvider;
    readonly picked: AgentProvider | undefined;
    readonly harness: AgentHarness;
    readonly effort: string;
    readonly thinking: boolean;
    readonly auto: boolean;
}

// What a pick reads of the world, handed in so that the reducer reads nothing else.
export interface PickWorld {
    // Most picks wait out a live turn; an account waits only while the model is generating (not parked on a card).
    readonly streaming: boolean;
    readonly generating: boolean;
    // Nothing of that live turn was sent: the reader's own pick waits for it no longer, and moves it (TurnClient.moveTurn).
    readonly unspent: boolean;
    // The session the daemon last reported for this chat, and whether this chat runs in this browser's own box.
    readonly session: SessionRef | undefined;
    readonly local: boolean;
    // Where a pick of a provider lands in this browser, and what a fresh chat starts on. No account: a fresh chat's is
    // the daemon's to pick (auto), never this browser's memory of an earlier one.
    readonly rememberedModel: (provider: AgentProvider) => string;
    // The loop a pick of a provider lands on: that provider's own last pick, so Codex's Claude Code loop never follows the
    // chat onto Grok, whose Claude Code loop needs a login of its own.
    readonly rememberedHarness: (provider: AgentProvider) => AgentHarness;
    // The loop a turn asked for on this one runs on, where the provider is signed in for another of its loops alone
    // (access.ts runningHarness).
    readonly runningHarness: (provider: AgentProvider, harness: AgentHarness) => AgentHarness;
    readonly defaults: () => SeedDefaults;
    // The model a chat on the API key `from` runs as on `to`, where `to` is the sign-in the key is filed under; undefined
    // for any other pair (sameModelElsewhere.ts modelOnKeySignIn).
    readonly modelOnKeySignIn: (from: AgentProvider, to: AgentProvider, model: string) => string | undefined;
}

/** A send that put a chat on auto onto the account it named: the provider it was on, and the record heard before it. */
export type PlacedSend = Pick<Selection, "provider" | "recorded">;

export type PickAction =
    | { readonly kind: `seed` }
    // The reader's own provider switch, remembered for the next new chat; mid-chat it lands at the next send.
    | { readonly kind: `selectProvider`; readonly provider: AgentProvider }
    // The same switch made by the app, owing the pick it moved the chat off back to this chat alone.
    | { readonly kind: `repointProvider`; readonly provider: AgentProvider }
    // Gives that pick back, now the provider it was moved off can serve it again.
    | { readonly kind: `restoreProvider` }
    // One picker row is provider + model; the harness is its own axis, so a model pick keeps it. `account` is a credential
    // row picked across providers (an account of the sign-in a key is filed under, PickerAccounts): picked with it.
    | { readonly kind: `selectModel`; readonly pick: TurnPick; readonly account?: string }
    // A role's model as the CARD's choice, not the user's: nothing is remembered, and nothing owed back later.
    | { readonly kind: `wearModel`; readonly pin: ModelPin }
    // The app's own swap off a model the provider no longer lists, owing it back (restoreModel).
    | { readonly kind: `displaceModel`; readonly model: string }
    | { readonly kind: `restoreModel` }
    // The app's own move off a row the catalog folds into another (one thinking level listed as a model of its own) onto
    // that row at the level it named: the same model, so nothing is owed back.
    | { readonly kind: `foldModel`; readonly model: string; readonly effort?: string }
    // A catalog answered: a model nobody named here resolves again against it (`modelSeeded`).
    | { readonly kind: `reseatModel` }
    | { readonly kind: `setEffort`; readonly effort: string }
    | { readonly kind: `setThinking`; readonly thinking: boolean }
    | { readonly kind: `setFast`; readonly fast: boolean }
    | { readonly kind: `setAuto`; readonly auto: boolean }
    | { readonly kind: `selectAccount`; readonly account: string }
    // The account a stopped turn went on on, once that turn opens here (heldMove.ts): where the chat runs, no pick any more.
    | { readonly kind: `accountMoved`; readonly account: string }
    // The pick the sandbox says it holds for this conversation (its card's `picked`), made in another window or on another
    // device; undefined once a turn has begun on it.
    | { readonly kind: `pickHeard`; readonly picked: HeldPick | undefined }
    // What the sandbox's card says the conversation runs on, when that changes (heardPicks.ts).
    | { readonly kind: `recordHeard`; readonly on: RecordedRun }
    // A turn or a press naming `account` started at the daemon, which is where a pick it carried is honoured.
    | { readonly kind: `accountTaken`; readonly account: string | undefined }
    | { readonly kind: `selectHarness`; readonly harness: AgentHarness }
    // The session as the daemon has it, bound to this chat.
    | { readonly kind: `bindSession`; readonly session: SessionRef }
    // A fork's selection: the source's picks ride across, no session does.
    | { readonly kind: `adopt`; readonly from: Selection }
    // A past Claude session from the history menu, resumed on the default account from the main tree's posture.
    | { readonly kind: `resumeHistory`; readonly sessionId: string }
    // Picks written outright, with no rule of their own: a restored tab, a route's or a role's answer. `seededModel`
    // says the model written was a seed in the chat it came from (a restored draft nobody named one in), not a pick.
    | { readonly kind: `set`; readonly picks: Partial<Picks>; readonly seededModel?: boolean }
    // A turn went out, on `account` where it named one; a held turn re-ran, a turn settled, a turn took its settings.
    | { readonly kind: `sent`; readonly account?: string | undefined }
    | { readonly kind: `rerun` }
    | { readonly kind: `settled` }
    | { readonly kind: `settingsTaken` }
    // A pick moved the turn that went out onto itself before anything of it was sent.
    | { readonly kind: `moved` }
    // The turn that went out was called back unsent: a switch is measured from where it was before (`sent`), and the
    // account pick the turn spent (`spent`) stands again.
    | { readonly kind: `calledBack`; readonly sent: SentTurn | undefined; readonly spent: string | undefined }
    // The sandbox never took the send that put a chat on auto onto an account, or let the whole conversation go with it.
    | { readonly kind: `unplaced`; readonly placed: PlacedSend };

// What a pick asks of the world beyond the selection, carried out by ComposerSelection.
export interface PickEffects {
    // The reader acted on this chat, which takes it out of the peek slot.
    readonly kept?: true;
    // The next new chat's defaults: the provider/model pair, the settings a pick writes through, the account per provider.
    readonly remember?: TurnPick;
    readonly defaults?: {
        readonly effort?: string;
        readonly thinking?: boolean;
        readonly auto?: boolean;
        // A loop is remembered for the provider it was picked on, never for every provider.
        readonly harness?: { readonly provider: AgentProvider; readonly harness: AgentHarness };
    };
    // The reader's own pick of who serves the next turn, told to the sandbox whole (pickTeller.ts): the next turn goes on
    // it whoever starts it, and the person's words already waiting go on it too.
    readonly tell?: true;
    // What the running segment reported (its model, its context meter) no longer describes the next turn.
    readonly segmentCut?: true;
    // The last speed answer described a turn run under the old fast pick.
    readonly fastStale?: true;
    // The session as the daemon last reported it, as this pick leaves it.
    readonly session?: SessionRef;
    // The one pending "switched" divider: follow the picks, stay in the record as it is, or be owed by a settle
    // (`settle` says whether a segment switch was made while the turn ran).
    readonly divider?: `refresh` | `freeze` | { readonly settle: boolean };
}

export interface PickOutcome {
    readonly selection: Selection;
    readonly effects: PickEffects;
}

// A chat before anything seeded it.
export const UNPICKED: Selection = {
    provider: `claude`,
    harness: `native`,
    account: undefined,
    recorded: undefined,
    pickedAccount: undefined,
    model: ``,
    modelSeeded: false,
    movedFrom: undefined,
    displacedModel: undefined,
    thinking: true,
    fast: false,
    auto: false,
    autoPicked: false,
    actsAs: undefined,
    startIn: undefined,
    effortPick: ``,
    modePick: startingMode(true),
    sent: undefined,
    switchedMidTurn: false,
};

const unchanged = (selection: Selection): PickOutcome => ({ selection, effects: {} });

// The picks a "switched" divider is measured by (ComposerSelection.switchPoint): where the next turn runs, and on what.
const ROUTING_PICKS = [`provider`, `account`, `harness`, `model`] as const satisfies readonly (keyof Picks)[];

// The world as the reader's own pick finds it: a live turn nothing of which was sent holds none of them back.
const forReader = (world: PickWorld): PickWorld => (world.unspent ? { ...world, streaming: false, generating: false } : world);

// Points the selection at `next`, re-scoping what belonged to the provider being left; undefined when refused (a live
// turn, or already there). The owed model was the old provider's, so it does not survive.
const pointAt = (selection: Selection, next: AgentProvider, world: PickWorld): Selection | undefined => {
    if (world.streaming || next === selection.provider) {
        return undefined;
    }
    return {
        ...selection,
        switchedMidTurn: selection.switchedMidTurn || world.unspent,
        provider: next,
        // Switching back to the session's own runtime shows its account again, the one the daemon runs it on, or before any
        // session, the record's. A pick made on the provider being left names none of the next one's accounts: another
        // provider starts on auto.
        account: [world.session, selection.recorded].find((ran) => ran?.provider === next)?.account,
        pickedAccount: undefined,
        model: world.rememberedModel(next),
        modelSeeded: true,
        harness: world.rememberedHarness(next),
        displacedModel: undefined,
    };
};

// Where a provider switch leaves the selection, and the cut and the divider it owes when it took.
const pointed = (selection: Selection, next: AgentProvider, world: PickWorld): { readonly selection: Selection; readonly effects: PickEffects } => {
    const moved = pointAt(selection, next, world);
    return moved === undefined ? { selection, effects: {} } : { selection: moved, effects: { segmentCut: true, divider: `refresh` } };
};

// A turn ran on the person's pick, which is then where the conversation runs.
const taken = (selection: Selection): PickOutcome => ({ selection: { ...selection, account: accountOf(selection), pickedAccount: undefined }, effects: {} });

// The chat on the account its turn went out naming: from the press that is where it runs, as its card says too. Left on
// auto until the session named the account, the picker went on asking where a turn naming none would go NOW, which moves as
// soon as this one counts on its account: it ticked another account than the card's for as long as the turn was being
// prepared (2026-12-27).
const placedOn = (selection: Selection, account: string | undefined): Selection =>
    account === undefined || accountOf(selection) !== undefined ? selection : { ...selection, account, recorded: { provider: selection.provider, account } };

const sentOn = (selection: Selection, model: string | undefined, world: PickWorld): SentTurn => ({
    provider: selection.provider,
    harness: selection.harness,
    account: accountOf(selection),
    model,
    over: world.session,
});

type Reducers = {
    readonly [K in PickAction["kind"]]: (selection: Selection, action: Extract<PickAction, { kind: K }>, world: PickWorld) => PickOutcome;
};

// Auto is a mode, not a route: arming it leaves provider and model as they were, so a chat whose reading never lands
// still has somewhere to run. Refused mid-stream: a reading taken now would name a model for a turn already running.
const setAuto = (selection: Selection, auto: boolean, world: PickWorld): PickOutcome =>
    world.streaming ? unchanged(selection) : { selection: { ...selection, auto }, effects: { defaults: { auto } } };

const REDUCERS: Reducers = {
    seed: (selection, _action, world) => {
        const defaults = world.defaults();
        const { provider, picked } = defaults;
        return {
            selection: {
                ...selection,
                provider,
                harness: defaults.harness,
                // Auto: the daemon places the first turn by serviceability.
                account: undefined,
                recorded: undefined,
                pickedAccount: undefined,
                model: world.rememberedModel(provider),
                modelSeeded: true,
                effortPick: defaults.effort,
                thinking: defaults.thinking,
                auto: defaults.auto,
                // A re-seeded draft starts over on today's picks; whatever a catalog owed the last one is gone with it.
                displacedModel: undefined,
                // Born displaced when the pick couldn't run here and something else was substituted.
                movedFrom: picked === undefined || picked === provider ? undefined : { provider: picked, value: world.rememberedModel(picked) },
            },
            effects: {},
        };
    },
    selectProvider: (selection, { provider }, world) => {
        const moved = pointAt(selection, provider, forReader(world));
        if (moved === undefined) {
            return unchanged(selection);
        }
        // A choice, so nothing is owed back: whatever the app had moved this chat from no longer applies.
        return {
            selection: { ...moved, movedFrom: undefined },
            effects: { kept: true, remember: { provider, value: moved.model }, segmentCut: true, divider: `refresh`, tell: true },
        };
    },
    repointProvider: (selection, { provider }, world) => {
        const moved = pointAt(selection, provider, world);
        if (moved === undefined) {
            return unchanged(selection);
        }
        const from: TurnPick = { provider: selection.provider, value: selection.model };
        return { selection: { ...moved, movedFrom: selection.movedFrom ?? from }, effects: { segmentCut: true, divider: `refresh` } };
    },
    restoreProvider: (selection, _action, world) => {
        const from = selection.movedFrom;
        if (from === undefined || world.streaming) {
            return unchanged(selection);
        }
        const back = pointed(selection, from.provider, world);
        // The model it was displaced FROM, not the provider's remembered one: each displaced chat is owed its own back.
        return { selection: { ...back.selection, model: from.value, modelSeeded: false, movedFrom: undefined }, effects: back.effects };
    },
    selectModel: (selection, { pick, account }, live) => {
        if (isAutoPick(pick)) {
            return setAuto(selection, true, live);
        }
        const world = forReader(live);
        if (world.streaming && pick.provider !== selection.provider) {
            return unchanged(selection);
        }
        const moved = pointed(selection, pick.provider, world);
        // Naming a model answers the question Auto was armed to ask. A choice, so nothing is owed back either: both
        // debts go, since a same-provider pick skips the provider switch's own clearing.
        const picked: Selection = { ...moved.selection, auto: false, model: pick.value, modelSeeded: false, movedFrom: undefined, displacedModel: undefined };
        // A same-provider swap earns a divider too: it re-reads the whole conversation on a model never seen.
        // An account named with the row is the person's pick of it, as selectAccount's is, and waits like one on a
        // generating turn.
        return {
            selection: account === undefined || world.generating ? picked : { ...picked, pickedAccount: account },
            effects: { ...moved.effects, kept: true, remember: pick, divider: `refresh`, tell: true },
        };
    },
    wearModel: (selection, { pin }, world) => {
        if (world.streaming) {
            return unchanged(selection);
        }
        const moved = pointed(selection, pin.provider, world);
        return {
            selection: {
                ...moved.selection,
                // Named, whoever named it: a role's card or Auto's own reading answers the question Auto asks.
                auto: false,
                model: pin.model,
                modelSeeded: false,
                effortPick: pin.effort ?? moved.selection.effortPick,
                thinking: pin.thinking ?? moved.selection.thinking,
                harness: pin.harness ?? moved.selection.harness,
                movedFrom: undefined,
                displacedModel: undefined,
            },
            effects: { ...moved.effects, kept: true, divider: `refresh` },
        };
    },
    displaceModel: (selection, { model }) => {
        if (model === selection.model) {
            return unchanged(selection);
        }
        // An empty id is not a pick (a fresh chat before its catalog lands, an ACP row), so nothing is owed for it.
        const owed = selection.model === `` ? selection.displacedModel : (selection.displacedModel ?? selection.model);
        return { selection: { ...selection, displacedModel: owed, model, modelSeeded: false }, effects: { divider: `refresh` } };
    },
    // Never mid-stream: the running turn keeps what it went out on, and the next catalog read moves the chat. Nothing is
    // remembered either, since the reader picked neither the row nor the level.
    foldModel: (selection, { model, effort }, world) =>
        world.streaming || model === selection.model
            ? unchanged(selection)
            : { selection: { ...selection, model, modelSeeded: false, effortPick: effort ?? selection.effortPick }, effects: { divider: `refresh` } },
    restoreModel: (selection) =>
        selection.displacedModel === undefined
            ? unchanged(selection)
            : { selection: { ...selection, model: selection.displacedModel, modelSeeded: false, displacedModel: undefined }, effects: { divider: `refresh` } },
    // Only a model nobody named, on a chat that has sent nothing: what a turn already went out on is the chat's own.
    reseatModel: (selection, _action, world) => {
        if (!selection.modelSeeded || selection.sent !== undefined || world.session !== undefined || world.streaming) {
            return unchanged(selection);
        }
        const model = world.rememberedModel(selection.provider);
        return model === selection.model || model === `` ? unchanged(selection) : { selection: { ...selection, model }, effects: {} };
    },
    // The PICK, not always the effort in force: the effort a turn runs at is this clamped to the model's scale.
    // A tier that runs only with thinking switches it on, for the next new chat too.
    setEffort: (selection, { effort }) => {
        const thinks = sendableThinking(effort, selection.thinking) === true && !selection.thinking ? { thinking: true } : {};
        return { selection: { ...selection, effortPick: effort, ...thinks }, effects: { defaults: { effort, ...thinks }, tell: true } };
    },
    // And switching thinking off leaves such a tier for one that runs without it.
    setThinking: (selection, { thinking }) => {
        const effort = thinking ? selection.effortPick : effortWithoutThinking(selection.effortPick);
        return effort === selection.effortPick
            ? { selection: { ...selection, thinking }, effects: { defaults: { thinking } } }
            : { selection: { ...selection, thinking, effortPick: effort }, effects: { defaults: { thinking, effort }, tell: true } };
    },
    // Never a default (see `fast`); the last answer described a turn run under the old setting.
    setFast: (selection, { fast }) => ({ selection: { ...selection, fast }, effects: { fastStale: true } }),
    setAuto: (selection, { auto }, world) => setAuto(selection, auto, world),
    // Allowed while a card waits on the user: the parked turn keeps its credential, and the divider waits for its settle.
    selectAccount: (selection, { account }, world) =>
        forReader(world).generating
            ? unchanged(selection)
            : {
                  selection: { ...selection, pickedAccount: account, switchedMidTurn: selection.switchedMidTurn || world.streaming },
                  effects: { kept: true, tell: true, divider: `refresh` },
              },
    accountMoved: (selection, { account }) => ({ selection: { ...selection, account, pickedAccount: undefined }, effects: { divider: `refresh` } }),
    pickHeard: (selection, { picked }, world) => {
        if (picked === undefined) {
            return selection.pickedAccount === undefined ? unchanged(selection) : taken(selection);
        }
        const crosses = picked.agent !== selection.provider;
        const cut = crosses || picked.harness !== selection.harness;
        const next: Selection = {
            ...selection,
            provider: picked.agent,
            harness: picked.harness,
            account: crosses ? (picked.agent === world.session?.provider ? world.session.account : undefined) : selection.account,
            pickedAccount: picked.account,
            model: picked.model ?? (crosses ? world.rememberedModel(picked.agent) : selection.model),
            modelSeeded: false,
            effortPick: picked.effort ?? selection.effortPick,
            auto: false,
            movedFrom: undefined,
            displacedModel: undefined,
        };
        return { selection: next, effects: cut ? { segmentCut: true, divider: `refresh` } : { divider: `refresh` } };
    },
    // A chat standing where the record stood goes where the record goes; an account written here for the next turn (a role's
    // pin, a run button's) stays, and so does a person's pick. Draws no divider: a move the sandbox makes it says itself, and
    // one a person made elsewhere is heard as their pick (pickHeard).
    recordHeard: (selection, { on }, world) => {
        const before = selection.recorded ?? world.session;
        const stood = selection.account === undefined || (before?.provider === selection.provider && before.account === selection.account);
        const follows = stood && on.provider === selection.provider && on.account !== undefined;
        return { selection: { ...selection, account: follows ? on.account : selection.account, recorded: on }, effects: {} };
    },
    // The pick is honoured once a turn naming it runs; a pick made since (another account) still waits for its own.
    accountTaken: (selection, { account }) => (selection.pickedAccount !== undefined && selection.pickedAccount === account ? taken(selection) : unchanged(selection)),
    // Meaningful only where the provider offers a choice of loop (harnessChoosable). A retired session takes its prompt
    // cache with it, as a provider switch does.
    selectHarness: (selection, { harness }, world) =>
        forReader(world).streaming || harness === selection.harness || harness === world.runningHarness(selection.provider, selection.harness)
            ? unchanged(selection)
            : {
                  selection: { ...selection, harness, switchedMidTurn: selection.switchedMidTurn || world.unspent },
                  effects: {
                      kept: true,
                      defaults: { harness: { provider: selection.provider, harness } },
                      segmentCut: true,
                      divider: `refresh`,
                      tell: true,
                  },
              },
    // The daemon's word on where the conversation runs, shown: how a move the daemon made by itself (a limit move, a
    // turn moved off an account that can no longer serve) reaches the composer. It decides nothing: a turn names no
    // account the daemon already holds (accountIntent). A remote box's foreign id and another provider's session are
    // never taken, and a session naming no account says nothing about one.
    // A standing pick is not its to touch, but for a new session minted on the pick: a turn ran there, which honours it.
    //
    // One session on another provider is taken: the daemon's own move off an API key its last turn was refused on, onto
    // the sign-in the key is filed under, with the same model (key-move.ts). Left on the key, the composer sent the
    // person's next message back to it, refused again. Only a session new to this chat says so: the record read again
    // later reports the same session, which must not undo a pick of the key made since.
    bindSession: (selection, { session }, world) => {
        const keyMove = world.local && session.provider !== selection.provider && session.id !== world.session?.id;
        const moved = keyMove ? world.modelOnKeySignIn(selection.provider, session.provider, selection.model) : undefined;
        if (moved !== undefined) {
            return {
                selection: {
                    ...selection,
                    provider: session.provider,
                    harness: session.harness,
                    account: session.account,
                    pickedAccount: undefined,
                    model: moved,
                    modelSeeded: false,
                    movedFrom: undefined,
                    displacedModel: undefined,
                },
                effects: { session },
            };
        }
        if (!world.local || session.provider !== selection.provider || session.account === undefined) {
            return { selection, effects: { session } };
        }
        const ranOnPick = session.account === selection.pickedAccount && session.id !== world.session?.id;
        if (session.account === selection.account && !ranOnPick) {
            // The card said so first (recordHeard), without a divider: one drawn since against the session before this is measured again.
            const offAnother = world.session !== undefined && world.session.account !== session.account;
            return { selection, effects: offAnother ? { session, divider: `refresh` } : { session } };
        }
        const bound: Selection = { ...selection, account: session.account, pickedAccount: ranOnPick ? undefined : selection.pickedAccount };
        return { selection: bound, effects: accountOf(bound) === accountOf(selection) ? { session } : { session, divider: `refresh` } };
    },
    // The PICKS, not what they currently clamp to: a fork inherits the user's choice, not one model's ceiling.
    adopt: (selection, { from }) => ({
        selection: {
            ...selection,
            provider: from.provider,
            harness: from.harness,
            account: accountOf(from),
            pickedAccount: undefined,
            model: from.model,
            modelSeeded: from.modelSeeded,
            effortPick: from.effortPick,
            thinking: from.thinking,
            fast: from.fast,
            modePick: from.modePick,
        },
        effects: {},
    }),
    // On auto: whichever account the daemon's serviceability pick lands on, which the session frame then names.
    resumeHistory: (selection, { sessionId }, world) => ({
        selection: {
            ...selection,
            // A turn on the tree the user is looking at plans before it touches anything.
            modePick: startingMode(false),
            provider: `claude`,
            harness: `native`,
            account: undefined,
            recorded: undefined,
            pickedAccount: undefined,
            model: world.rememberedModel(`claude`),
            modelSeeded: true,
            // A restored conversation is a fresh identity in this tab; it inherits no catalog's debt.
            displacedModel: undefined,
            // Whatever the session last ran on, this window never sent it, so no swap can claim a lost cache.
            sent: undefined,
        },
        effects: { session: { id: sessionId, provider: `claude`, account: undefined, harness: `native` } },
    }),
    // An account written outright (a restored tab, the fleet's record of the run, a route's answer) is nobody's hand pick.
    // Picks that decide where the next turn runs still move the divider with them: one drawn under the picks being
    // replaced would otherwise stand over a send that no longer makes that switch.
    // A model written outright is that chat's own (a restored tab's, a route's answer), never re-resolved by a catalog.
    set: (selection, { picks, seededModel }) => ({
        selection: {
            ...selection,
            ...picks,
            pickedAccount: `account` in picks ? undefined : selection.pickedAccount,
            modelSeeded: `model` in picks ? seededModel === true : selection.modelSeeded,
        },
        effects: ROUTING_PICKS.some((pick) => pick in picks) ? { divider: `refresh` } : {},
    }),
    // The divider, if any, is frozen into the record by the segment cut, and this turn is what a swap is measured by.
    sent: (selection, { account }, world) => {
        const placed = placedOn(selection, account);
        return { selection: { ...placed, sent: sentOn(placed, placed.model, world), modelSeeded: false }, effects: { divider: `freeze` } };
    },
    // Which model a held turn runs again on is the daemon's to say, so a swap is still measured from the last one sent.
    rerun: (selection, _action, world) => ({ selection: { ...selection, sent: sentOn(selection, sentModelOf(selection), world) }, effects: { divider: `freeze` } }),
    settled: (selection) => ({ selection: { ...selection, switchedMidTurn: false }, effects: { divider: { settle: selection.switchedMidTurn } } }),
    moved: (selection, _action, world) => ({ selection: { ...selection, sent: sentOn(selection, selection.model, world), switchedMidTurn: false }, effects: {} }),
    // A pick made since the turn spent one stands instead.
    calledBack: (selection, { sent, spent }) => ({
        selection: { ...selection, sent, pickedAccount: selection.pickedAccount ?? (spent === selection.account ? spent : undefined) },
        effects: {},
    }),
    // Back to auto, so its next send is placed afresh; on another provider since, only the record it stood on goes.
    unplaced: (selection, { placed }) => ({
        selection: { ...selection, account: placed.provider === selection.provider ? undefined : selection.account, recorded: placed.recorded },
        effects: {},
    }),
    // Spends Auto's one-turn mark. Not the account pick: settings taken are not a turn run (words queued behind a card go
    // into the parked turn, on its account), so the pick waits for `accountTaken`.
    // The loop the turn goes out on is the chat's from here: a sign-in made later for another of its loops moves chats
    // that have not started, never one whose session is on this one.
    settingsTaken: (selection, _action, world) => {
        const harness = world.runningHarness(selection.provider, selection.harness);
        return selection.autoPicked || harness !== selection.harness ? { selection: { ...selection, autoPicked: false, harness }, effects: {} } : unchanged(selection);
    },
};

// The table is keyed by the action's own kind, so the entry read always takes the action it is handed.
export const reduceSelection = (selection: Selection, action: PickAction, world: PickWorld): PickOutcome =>
    (REDUCERS[action.kind] as (selection: Selection, action: PickAction, world: PickWorld) => PickOutcome)(selection, action, world);
