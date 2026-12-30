import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import type { RunnerSummary } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { computed, nextTick, type Ref, ref, watch } from "vue";
import { otherBoxes } from "../../../../models/sandbox/live/fleetAcross";
import { modelLabelFor } from "../../../../models/providers/providerCatalog";
import type { QuickPick, QuickPickSources } from "../../composer/composerQuickPick";
import { drillMention, fileMention, mentionQueryAt, replaceMention } from "../../composer/useMentions";
import { type SendLater, timeChoices } from "../../../../models/conversations/drafts/sendLater";
import { chatPickable, type PickerEntry } from "../../../../models/conversations/accounts/modelPickerState";
import { pickerSource, readinessOf } from "../../../../models/conversations/accounts/pickerSource";
import { effortsFor } from "../../../../models/providers/effortScale";
import { ensureProviderCommands, loadAllProviderModels } from "../../../../models/conversations/accounts/useChat-catalog";
import { providerWithheld } from "../../../../models/providers/aiReach";
import { isReviewCommand } from "../../../../models/providers/reviewCommands";
import { type SlashRow, slashMatches, slashRunOf } from "../../../../models/conversations/commands/slashCommands";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { startOnly } from "../../../../models/conversations/session/picks/severalStarts";
import type { ConversationView } from "../../../../models/conversations/panel/useChat-view";
import { placeByHand } from "./composerControls";

// The two lists that open over one pane's composer as it is typed into: an `@`-token at the caret opens the picker over
// files and the four turn settings, and a leading `/` with the caret still in the first token opens the commands: the
// composer's own and the provider's (slashCommands.ts). Escape dismisses until the token changes; a pick rewrites the
// draft and lands the caret after it.

// The pill whose value an `@` pick just changed, pulsed once: the token vanishes from the text, so the eye is sent to
// where the setting now lives.
export type FlashedControl = `role` | `placement` | `model` | `effort` | `later` | `land`;
const FLASH_MS = 700;

export interface PopoversHost {
    readonly view: ConversationView;
    // The `/` list: the composer's own commands beside the provider's (composerCommands.ts rows).
    readonly commands: Readonly<Ref<readonly SlashRow[]>>;
    readonly input: Readonly<Ref<HTMLTextAreaElement | null>>;
    readonly grow: () => void;
    readonly roles: Readonly<Ref<readonly Role[]>>;
    readonly pickRole: (id: string | undefined) => void;
    // Where the chat may be placed: nowhere else while it lives in another box, or once the board has seen it.
    readonly placement: {
        readonly remote: Readonly<Ref<boolean>>;
        readonly shown: Readonly<Ref<boolean>>;
        readonly runners: Readonly<Ref<readonly RunnerSummary[]>>;
    };
    // A picked workflow greys the row's setting pills, and the picker withholds the same kinds.
    readonly steered: Readonly<Ref<boolean>>;
    // A guest is shown no tree, so nothing to mention.
    readonly isGuest: Readonly<Ref<boolean>>;
    // When the message goes: whether a booking is offered here, the agents it can wait for, and the panel for a time of
    // the reader's own, which a typed token cannot hold.
    readonly later: {
        readonly offered: Readonly<Ref<boolean>>;
        readonly targets: Readonly<Ref<readonly { readonly id: string; readonly title: string }[]>>;
        readonly open: () => void;
    };
    // Whether finished work lands by itself (composerLanding.ts), where that is the reader's to answer.
    readonly landing: {
        readonly offered: Readonly<Ref<boolean>>;
        readonly lands: Readonly<Ref<boolean>>;
        readonly set: (on: boolean) => void;
    };
}

// What the `@` picker may change, mirroring the pill row control for control: a kind the row refuses is `undefined`.
// The models a pick by keyboard may land on, which has no use for a row that refuses it: helper-only models are left out,
// so are the models of providers the reader may not run (Access ▸ People), and mid-turn every other provider's.
// The window's side's own (pickerSource.ts): this computer's coding agents where it runs them.
export const pickableEntries = ({ provider, streaming }: Pick<ConversationView, "provider" | "streaming">): readonly PickerEntry[] =>
    pickerSource.value
        .entries()
        .filter((entry) => chatPickable(entry) && !providerWithheld(entry.provider) && (!streaming.value || entry.provider === provider.value));

const quickSourcesOf = (chat: Conversation, host: PopoversHost): QuickPickSources => {
    const steered = host.steered.value;
    const { selection } = chat;
    const provider = selection.provider.value;
    return {
        role: steered || host.placement.remote.value ? undefined : { roles: host.roles.value, picked: selection.actsAs.value },
        sandbox:
            !host.placement.shown.value || chat.registered.value
                ? undefined
                : {
                      runners: host.placement.runners.value.filter((runner) => runner.online),
                      boxes: otherBoxes.value.filter((box) => box.state === `ready`).map((box) => ({ id: box.sandbox.id, name: box.sandbox.name })),
                      box: chat.box.value,
                      runner: chat.runner.value,
                  },
        // Mid-stream only a same-provider swap is allowed (the `selectModel` pick), so the rest aren't listed.
        model: steered
            ? undefined
            : {
                  entries: pickableEntries(host.view),
                  provider,
                  model: selection.model.value,
                  label: modelLabelFor(provider, selection.model.value),
                  readiness: (entry) => readinessOf(pickerSource.value, entry),
                  older: pickerSource.value.older,
              },
        effort: steered || selection.auto.value || !selection.capabilities.value.effort ? undefined : effortSourceOf(chat),
        // Both are this sandbox's, and neither is the send's while a workflow takes it, as their pills say.
        send: steered || host.placement.remote.value || !host.later.offered.value ? undefined : sendSourceOf(chat, host.later.targets.value),
        land: steered || host.placement.remote.value || !host.landing.offered.value ? undefined : { lands: host.landing.lands.value },
    };
};
// Read at the token, not ticking: the list is open for the seconds a pick takes.
const sendSourceOf = (chat: Conversation, targets: readonly { readonly id: string; readonly title: string }[]): NonNullable<QuickPickSources[`send`]> => {
    const now = Date.now();
    return { picked: chat.sendLater.value, now, choices: timeChoices(now), targets };
};
const effortSourceOf = (chat: Conversation): NonNullable<QuickPickSources[`effort`]> => {
    const { selection } = chat;
    return { options: effortsFor(selection.provider.value, selection.model.value, selection.thinking.value, selection.harness.value), picked: selection.effort.value };
};

// A setting pick goes through the same setter its pill uses and leaves no text behind; which pill it changed.
const applyQuickPick = (chat: Conversation, pick: QuickPick, host: Pick<PopoversHost, "pickRole" | "later" | "landing">): FlashedControl | undefined => {
    const { pickRole } = host;
    switch (pick.kind) {
        case `send`:
            return applySend(chat, pick.to, host.later.open);
        case `land`:
            host.landing.set(pick.on);
            return `land`;
        case `role`:
            pickRole(pick.id);
            return `role`;
        case `sandbox`:
            placeByHand(chat, { box: pick.box, runner: pick.runner });
            return `placement`;
        case `model`:
            startOnly(chat, pick.entry);
            return `model`;
        case `effort`:
            chat.selection.apply({ kind: `setEffort`, effort: pick.value });
            return `effort`;
        default:
            return undefined;
    }
};

// Now clears the pick; a time of the reader's own opens the panel, since no typed token holds a date; anything else is
// the pick, whose pill pulses.
const applySend = (chat: Conversation, to: SendLater | `now` | `custom`, openPanel: () => void): FlashedControl | undefined => {
    if (to === `custom`) {
        openPanel();
        return undefined;
    }
    chat.sendLater.value = to === `now` ? undefined : to;
    return to === `now` ? undefined : `later`;
};

// The commands a typed token could still become, the harness's own reviewer first (reviewCommands.ts): a list of forty
// would otherwise bury it past the popover's eighth row.
const commandsMatching = (commands: readonly SlashRow[], needle: string | undefined): readonly SlashRow[] =>
    needle === undefined ? [] : slashMatches(commands, needle, isReviewCommand);

export const useComposerPopovers = (host: PopoversHost) => {
    const { draft } = host.view;
    const availableCommands = host.commands;
    const caret = ref(0);
    const popoverDismissed = ref(false);
    const activeMention = computed(() => mentionQueryAt(draft.value, caret.value));
    const slashQuery = computed<string | undefined>(() => {
        if (availableCommands.value.length === 0 || !draft.value.startsWith(`/`)) {
            return undefined;
        }
        const upto = draft.value.slice(1, caret.value);
        return caret.value >= 1 && !/\s/.test(upto) ? upto : undefined;
    });
    watch([() => activeMention.value?.query, slashQuery], () => {
        popoverDismissed.value = false;
    });
    // Commands the typed token could still become; nothing to show closes the popover rather than drawing an empty one.
    const commandMatches = computed<readonly SlashRow[]>(() => commandsMatching(availableCommands.value, slashQuery.value?.toLowerCase()));
    // Files complete against this workspace's tree, so a conversation in another box is offered none.
    const filesOffered = computed(() => !host.placement.remote.value);
    const quickSources = computed(() => quickSourcesOf(host.view.conversation.value, host));
    const quickOffered = computed(() => filesOffered.value || Object.values(quickSources.value).some((source) => source !== undefined));
    const mentionOpen = computed(() => activeMention.value !== undefined && !popoverDismissed.value && quickOffered.value && !host.isGuest.value);

    // The list searches every provider's models, but a first paint reads only the open chat's catalog and every other
    // native provider's floor is empty, so `@composer` found Cursor's rows only once the model picker had been opened
    // (it warms them all). Warmed on opening, the picker's way: once per open, not per keystroke.
    watch(mentionOpen, (open, was) => {
        if (open && was !== true && quickSources.value.model !== undefined) {
            void loadAllProviderModels();
        }
    });

    // Only when this composer has none of the provider's (ensureProviderCommands is a no-op once known), on a provider
    // switch or a typed `/`; never from inside `availableCommands`, where a getter's fetch would refire on every
    // re-evaluation.
    watch(
        [host.view.provider, () => draft.value.startsWith(`/`)],
        ([target]) => {
            if (host.view.availableCommands.value.length === 0) {
                void ensureProviderCommands(target);
            }
        },
        { immediate: true },
    );

    // Puts the picked text into the draft and lands the caret after it, keeping the box focused.
    const applyDraftEdit = (text: string, nextCaret: number): void => {
        draft.value = text;
        void nextTick(() => {
            const el = host.input.value;
            if (el) {
                el.focus();
                el.setSelectionRange(nextCaret, nextCaret);
            }
            caret.value = nextCaret;
            host.grow();
        });
    };

    const flashed = ref<FlashedControl>();
    const flash = (control: FlashedControl): void => {
        flashed.value = control;
        setTimeout(() => {
            if (flashed.value === control) {
                flashed.value = undefined;
            }
        }, FLASH_MS);
    };

    return {
        caret,
        popoverDismissed,
        activeMention,
        commandMatches,
        filesOffered,
        quickSources,
        mentionOpen,
        commandOpen: computed(() => !mentionOpen.value && commandMatches.value.length > 0 && !popoverDismissed.value),
        flashed,
        // Lights one control for a moment, for a change made from outside the row (the fleet strip placing the draft).
        flash,
        // Whether this draft runs as a command: the whole first word against the names (and our aliases), the same rule
        // the daemon applies on arrival (the popover matches only the typed token).
        commandRun: computed<SlashRow | undefined>(() => slashRunOf(draft.value, availableCommands.value)),
        syncCaret: (): void => {
            caret.value = host.input.value?.selectionStart ?? draft.value.length;
        },
        // A file becomes `@path `, the wire form; a summary row rewrites the token into that kind's drill; a setting
        // leaves nothing behind and pulses the pill it changed.
        pickMention: (pick: QuickPick): void => {
            const mention = activeMention.value;
            if (mention === undefined) {
                return;
            }
            if (pick.kind === `file` || pick.kind === `drill`) {
                const result = replaceMention(
                    draft.value,
                    mention,
                    caret.value,
                    pick.kind === `file` ? fileMention(pick.path) : drillMention(pick.into),
                );
                applyDraftEdit(result.text, result.caret);
                return;
            }
            const control = applyQuickPick(host.view.conversation.value, pick, host);
            const result = replaceMention(draft.value, mention, caret.value, ``);
            applyDraftEdit(result.text, result.caret);
            if (control !== undefined) {
                flash(control);
            }
        },
        pickCommand: (name: string): void => {
            const rest = draft.value.slice(caret.value);
            const inserted = `/${name} `;
            applyDraftEdit(`${inserted}${rest.startsWith(` `) ? rest.slice(1) : rest}`, inserted.length);
        },
        // A recalled message is complete, so autocomplete mustn't reopen over it: dismissed on the next tick.
        recallInto: (text: string): void => {
            applyDraftEdit(text, text.length);
            void nextTick(() => {
                popoverDismissed.value = true;
            });
        },
    };
};

export type ComposerPopovers = ReturnType<typeof useComposerPopovers>;
