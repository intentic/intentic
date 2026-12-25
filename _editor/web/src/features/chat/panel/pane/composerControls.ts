import type { AgentProvider, PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import type { Tip } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed, type Ref, ref, watch } from "vue";
import { useModelOpen } from "../../composer/unsent/composerModelOpen";
import { boxNameOf, sandboxesElsewhere } from "../../../../models/fleet/fleetScope";
import { placedRunner } from "../../../../models/placement/runnerPlacement";
import { runnerNameOf, useRunners } from "../../../../models/sandbox/devices/useRunners";
import { providerDisplayLabel } from "../../../../models/providers/providerCatalog";
import { draftFleet } from "../fleet/fleetPlacement";
import { rosterCard } from "../../session/chatQueues";
import { useComposerLanding } from "../../composer/composerLanding";
import type { useStartFrom } from "../../composer/composerStartFrom";
import { type ComposerControl, type ComposerControlSituation, overflowRows, ridesRow } from "../../composer/composerMore";
import { computerAgents, supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { composerModelName, composerModelReading } from "../../composer/composerModelLabel";
import { modeMeta } from "../../models/catalog";
import type { RunThrough } from "../../models/run-settings/useRunThrough";
import { startingMode } from "../../../../models/conversations/run/turnDefaults";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { useSealHouse } from "../../../../models/conversations/seal/useSealHouse";

// The composer's settings for one pane: which stand as chips in its line and which wait in the overflow (where the
// conversation runs among them: a chip once it is placed elsewhere, an overflow row while it is here), the one open flag
// per picker, and the precedence between the choices that rewrite what Send means (an armed edit, a workflow badge, the
// agent's voice). What each chip says is composerSet.ts's.

// Where each picker opens while its own chip stands; the overflow button stands in for it otherwise.
export interface ControlPills {
    readonly mode: Readonly<Ref<HTMLElement | undefined>>;
    readonly placement: Readonly<Ref<HTMLElement | undefined>>;
    readonly startFrom: Readonly<Ref<HTMLElement | undefined>>;
    readonly role: Readonly<Ref<HTMLElement | undefined>>;
    readonly runThrough: Readonly<Ref<HTMLElement | undefined>>;
    readonly more: Readonly<Ref<HTMLElement | undefined>>;
}

// Where the next agent runs: this sandbox (neither), one of its runners, or another box. The two axes are one choice,
// so each pick clears the other: a runner belongs to the sandbox that paired it, and "that runner in another box" names
// nothing there. Refused once the board has seen the conversation, since placement latches with the branch then.
export const placeConversation = (
    conversation: Conversation,
    at: { readonly box?: string | undefined; readonly runner?: string | undefined },
): boolean => {
    if (conversation.registered.value) {
        return false;
    }
    conversation.box.value = at.box;
    conversation.runner.value = at.runner;
    return true;
};

// The reader's own pick of where it runs, which no automatic placement moves again (fleetPlacement.ts autoPlacement).
// This sandbox picked from the places is their answer to the fleet's offer too, so that goes.
export const placeByHand = (conversation: Conversation, at: Parameters<typeof placeConversation>[1]): boolean => {
    if (!placeConversation(conversation, at)) {
        return false;
    }
    const draft = draftFleet(conversation);
    draft.by = `person`;
    draft.dismissed = at.box === undefined && at.runner === undefined;
    return true;
};

// Back to this sandbox by the chip's ×: undoing a placement, so an offer it answered stands again for another press.
export const unplace = (conversation: Conversation): void => {
    if (placeConversation(conversation, {})) {
        draftFleet(conversation).by = `person`;
    }
};

// Somewhere other than this sandbox: the one placement that is said, since it is not the default.
const placedElsewhere = (conversation: Conversation): boolean => placedRunner(conversation) !== undefined || conversation.box.value !== undefined;

export interface ControlsHost {
    readonly conversation: () => Conversation;
    // The posture the mode pill names: the live turn's own when it moved itself, else the pick.
    readonly mode: Readonly<Ref<PermissionMode>>;
    readonly provider: Readonly<Ref<AgentProvider>>;
    readonly model: Readonly<Ref<string>>;
    readonly runThrough: Pick<RunThrough, "open" | "state" | "clear">;
    // A picked workflow takes the composer over: its badge greys the setting pills.
    readonly steered: Readonly<Ref<boolean>>;
    readonly editing: Readonly<Ref<ChatMessage | undefined>>;
    readonly pills: ControlPills;
    // Plain words (a reader who does not write code) and a guest: what the overflow offers them (composerMore.ts).
    readonly plain: Readonly<Ref<boolean>>;
    readonly guest: Readonly<Ref<boolean>>;
    // Where a new agent starts (composerStartFrom.ts): its own picker, and its part of the situation.
    readonly startFrom: ReturnType<typeof useStartFrom>;
}

// What a pane's own refs say beside its host: where else it could run, whether the agent's voice is armed, whether it
// lives in another sandbox, whether it has a transcript to write into, and its answer about landing.
interface PaneFacts {
    readonly placementShown: boolean;
    readonly voiceAgent: boolean;
    readonly remote: boolean;
    readonly placeable: boolean;
    readonly landing: ReturnType<typeof useComposerLanding>;
    readonly seal: SealReading;
}

// Whether a new chat starts private: offered while the house lets it be and nothing has been sent,
// answered by the reader's own press, else by the house's start for them.
interface SealReading {
    readonly offered: boolean;
    readonly closed: boolean;
    readonly own: boolean;
}

// What the row shows vs. what the overflow holds (composerMore.ts owns the rule; this is one pane's reading of it).
const situationOf = (host: ControlsHost, facts: PaneFacts): ComposerControlSituation => {
    const conversation = host.conversation();
    return {
        mode: host.mode.value,
        startingMode: startingMode(conversation.isolated.value, conversation.conversationId),
        placementOffered: facts.placementShown,
        placed: placedElsewhere(conversation),
        placementFixed: conversation.registered.value,
        ...host.startFrom.situation.value,
        sealOffered: facts.seal.offered,
        sealPrivate: facts.seal.closed,
        sealOwn: facts.seal.own,
        role: conversation.selection.actsAs.value,
        runThrough: host.runThrough.state.value,
        voiceAgent: facts.voiceAgent,
        roleOffered: !facts.remote,
        voiceOffered: facts.placeable,
        landOffered: facts.landing.offered.value,
        lands: facts.landing.lands.value,
        landOwn: facts.landing.own.value,
        plain: host.plain.value,
        guest: host.guest.value,
        // An agent on this computer itself, outside every sandbox: only its mode is shaped here (composerMore.ts).
        computer: computerAgents.value,
    };
};

export const useComposerControls = (host: ControlsHost) => {
    const { conversation, runThrough } = host;
    // One open flag per picker menu (desktop panel or mobile sheet), not one per surface: they drifted apart once.
    const modelOpen = useModelOpen(conversation);
    const modeOpen = ref(false);
    const roleOpen = ref(false);
    const placementOpen = ref(false);
    // The send's caret menu: when the message goes (a time, another agent's land), and the ways around a spent allowance.
    const laterOpen = ref(false);
    const moreOpen = ref(false);
    // Armed, the next Send places the words into the transcript as the agent's (no turn) and disarms itself.
    const voiceAgent = ref(false);

    // Where this conversation lives: undefined for this browser's own sandbox; set, the turn runs on that daemon and
    // this pane is one of its renderers, so each control that only makes sense here refuses on its own.
    const conversationBox = computed(() => conversation().box.value);
    const remote = computed(() => conversationBox.value !== undefined);
    // The box's name off the roster, not copied onto the conversation, so a rename can't go stale here.
    const remoteName = computed(() =>
        conversationBox.value === undefined ? undefined : (boxNameOf.value.get(conversationBox.value) ?? t(`chat.chatPlacementMenu.anotherSandbox`)),
    );
    const { runners: pairedRunners } = useRunners();
    // Offered where there is somewhere else to run, or once the chat is placed.
    const placementShown = computed(
        () => pairedRunners.value.length > 0 || sandboxesElsewhere.value || placedRunner(conversation()) !== undefined || remote.value,
    );
    // Writing as the agent needs a registry entry to place into, which the chat has from its first turn on.
    const placeable = computed(() => conversation().registered.value || rosterCard(conversation()) !== undefined);
    // Whether its finished work lands by itself, as this chat answers it (composerLanding.ts); where a new agent starts.
    const landing = useComposerLanding(conversation);
    const { house } = useSealHouse();
    const startsPrivate = computed(() => house.value?.startsPrivate ?? false);
    const seal = computed((): SealReading => {
        const draft = conversation().privateDraft.value;
        return {
            offered: house.value !== undefined && house.value.mode !== `everyone` && !conversation().registered.value,
            closed: draft ?? startsPrivate.value,
            own: draft !== undefined && draft !== startsPrivate.value,
        };
    });

    // The pill's own rule (composerModelLabel.ts), read here for the accessible name beside it too.
    const modelReading = computed(() =>
        composerModelReading({
            provider: host.provider.value,
            harness: conversation().selection.harness.value,
            model: host.model.value,
            auto: conversation().selection.auto.value,
        }),
    );

    const controlSituation = computed(() =>
        situationOf(host, { placementShown: placementShown.value, voiceAgent: voiceAgent.value, remote: remote.value, placeable: placeable.value, landing, seal: seal.value }),
    );
    // Whether the send's caret may book this message for later: a booking is held by this sandbox's own daemon, for a
    // send nothing else claims (a workflow or a loop takes the message somewhere a booking cannot follow).
    const laterOffered = computed(() => supportsRoute(`agent.queueSchedule`) && !remote.value && runThrough.state.value === `idle`);
    const inRow = computed(() => ridesRow(controlSituation.value));
    const moreRows = computed(() => overflowRows(controlSituation.value));
    // Each picker opens over whichever element it was reached from, so nothing anchors to an element that has gone.
    const anchorOf = (control: ComposerControl, own: Readonly<Ref<HTMLElement | undefined>>) =>
        computed(() => (inRow.value[control] ? own.value : host.pills.more.value));

    const flags = { mode: modeOpen, placement: placementOpen, startFrom: host.startFrom.open, role: roleOpen, runThrough: runThrough.open, voice: voiceAgent };

    // Only one answer to "what does send do" can hold, and an armed edit wins as the most specific act; cleared visibly
    // rather than disabled, so the precedence is seen rather than discovered by pressing Send.
    watch(host.editing, (armed) => {
        if (armed === undefined) {
            return;
        }
        voiceAgent.value = false;
        runThrough.clear();
        conversation().sendLater.value = undefined;
    });
    // A workflow badge takes the composer over: an armed voice under it misattributes the next send, and the panels
    // its greyed pills open close with them. Run-through stays live, since it holds the pick.
    watch(host.steered, (steered) => {
        if (!steered) {
            return;
        }
        voiceAgent.value = false;
        for (const open of [modelOpen, modeOpen, roleOpen, laterOpen, moreOpen, host.startFrom.open]) {
            open.value = false;
        }
    });

    return {
        modelOpen,
        modeOpen,
        roleOpen,
        placementOpen,
        laterOpen,
        moreOpen,
        voiceAgent,
        landing,
        controlSituation,
        laterOffered,
        conversationBox,
        remote,
        pairedRunners,
        placementShown,
        placementLabel: computed(() => remoteName.value ?? runnerNameOf(pairedRunners.value, placedRunner(conversation())) ?? t(`chat.composerQuickPick.here`)),
        modelReading,
        modelLabelText: computed(() => composerModelName(modelReading.value)),
        // Our own text, always a real model name; `providerDisplayLabel` covers capability-derived providers too.
        providerName: computed(() => providerDisplayLabel(host.provider.value)),
        modeLabel: computed(() => modeMeta(host.mode.value).label),
        modeIcon: computed(() => modeMeta(host.mode.value).icon),
        inRow,
        moreRows,
        // What's behind the overflow button, said on the button: the one thing it owes a reader before the press.
        moreHint: computed(
            (): Tip => ({
                title: host.plain.value ? t(`chat.chatPane.plain.moreSettings`) : t(`chat.chatPane.moreComposerSettings`),
                rows: moreRows.value.map((row) => ({ label: row.label, value: row.value })),
            }),
        ),
        modeAnchor: anchorOf(`mode`, host.pills.mode),
        placementAnchor: anchorOf(`placement`, host.pills.placement),
        startFromAnchor: anchorOf(`startFrom`, host.pills.startFrom),
        roleAnchor: anchorOf(`role`, host.pills.role),
        runThroughAnchor: anchorOf(`runThrough`, host.pills.runThrough),
        // Its chip stands at the line's start, More (and the computer's own mode pill) at the row's end: the panel keeps to that side.
        crossOf: (control: ComposerControl): `start` | `end` => (inRow.value[control] && controlSituation.value.computer !== true ? `start` : `end`),
        // A row hands off to the control that owns the choice, closing the overflow first so the next panel's
        // dismissal never catches the same press; voice, landing and who reads it have nothing to pick, so their rows
        // are the press.
        openFromMore: (control: ComposerControl): void => {
            moreOpen.value = false;
            if (control === `land`) {
                landing.toggle();
            } else if (control === `seal`) {
                conversation().privateDraft.value = !startsPrivate.value;
            } else {
                flags[control].value = true;
            }
        },
    };
};
