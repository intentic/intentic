<script setup lang="ts">
import { computed } from "vue";
import type { AgentHarness, AgentProvider, ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import ModelPicker from "../../../chat/models/ModelPicker.vue";
import PickerRunSettings from "../../../chat/models/run-settings/PickerRunSettings.vue";
import PickerFooter from "../../../chat/models/PickerFooter.vue";
import PickerAccounts from "../../../chat/accounts/PickerAccounts.vue";
import PickerStatus from "../../../chat/accounts/PickerStatus.vue";
import { usePickerAccounts } from "../../../chat/accounts/pickerAccounts";
import type { TurnPick } from "../../../../models/conversations/run/turnDefaults";
import { loopRowShown, offeredLoops } from "../../../../models/providers/offeredLoops";
import { type JobKind, jobEntries, type PickerEntry } from "../../../../models/conversations/accounts/modelPickerState";
import { runningHarness } from "../../../../models/providers/access";
import { carryPinKnobs, defaultPinRunSettings, honoredPinKnobs, usePickerRunSettings } from "../../../../models/providers/pickerRunSettings";
import { useChat } from "../../../../models/conversations/run/useChat";

// Full app model picker (composer's ModelPicker), pointed at one entry of a pinned list. Effort, thinking, fast and
// harness live per entry, not shared, and draw only where the run would honour them. Where the list's entries may name
// the account that pays (`accounts`, a setup's), the composer's own account rows (PickerAccounts) follow, "Any account"
// first: an entry naming none runs on the account with the most room, as every entry did before entries could name one.

const emit = defineEmits<{ pick: [ModelPin]; configure: [ModelPin]; close: [] }>();
const {
    pin,
    current,
    knobs = false,
    accounts = false,
    taken = [],
    helperJobs = false,
    kinds = [],
} = defineProps<{
    // Undefined while adding: nothing exists yet to configure until the entry's own row reopens this panel.
    pin?: ModelPin | undefined;
    // While adding: the model the job itself runs on first, the one the list ticks. Undefined for a job with none.
    current?: ModelPin | undefined;
    // Whether this list's entries carry their own run settings.
    knobs?: boolean;
    // Whether this list's entries may name the account that pays.
    accounts?: boolean;
    // Already-taken entries stay visible but unpickable, so the list doesn't shift under you as you use it.
    taken?: readonly string[];
    // Whether the list feeds one-shot helper jobs only (commit messages, titles): the one place a model that cannot run
    // a turn may be picked. A run job or a role is a turn.
    helperJobs?: boolean;
    // What the list's jobs take beside text: the one place a model that does only that may be picked.
    kinds?: readonly JobKind[];
}>();

// What the list ticks is the job's own model, never the chat's: ticking the chat's model on a job that does not run it
// read as that job's current model, and it was picked as one. A job with no model ticks nothing, and the chat's
// provider only decides which lane the list opens on.
const chat = useChat();
const shown = computed<ModelPin | undefined>(() => pin ?? current);
const provider = computed<AgentProvider>(() => shown.value?.provider ?? chat.provider.value);
const model = computed(() => shown.value?.model ?? ``);
const harness = computed<AgentHarness>(() => runningHarness(provider.value, pin?.harness ?? `native`));

// A model that decides or draws is asked once and answers: no agent runs on it, so nothing about how one runs is its to set.
const askedOnce = computed(() => jobEntries.value.some((entry) => entry.provider === provider.value && entry.value === model.value));

/* THE THREE CONTROLS FOR HOW THIS ENTRY IS RUN — effort, extended thinking, speed — are the shell picker's own (pickerRunSettings.ts). */
const { hasContent: runSettingsOffered } = usePickerRunSettings(
    provider,
    model,
    harness,
    computed(() => pin?.thinking),
    computed(() => pin?.effort),
);

const runSettingsShown = computed(() => !askedOnce.value && runSettingsOffered.value);

// The harness row: a choice where the daemon offers this provider several loops (offeredLoops, not a second list kept in
// sync by hand), and either way what the loop can't do and what its vendor says, the honest half of a choice made for
// runs nobody is watching.
const loopShown = computed(() => !askedOnce.value && loopRowShown(provider.value, offeredLoops(provider.value), harness.value));

// The account rows: only on an entry already in the list (adding has nothing to name an account on yet, as with the knobs),
// and only where there is a choice to make. A routed provider's subscriptions, which nobody picks between, are no choice.
const { choosable } = usePickerAccounts(provider, harness, model);
const accountsShown = computed(() => accounts && pin !== undefined && choosable.value);

// Whether the footer earns its border and padding: never draw a rule over nothing.
const footerVisible = computed(() => (knobs && pin !== undefined && (runSettingsShown.value || loopShown.value)) || accountsShown.value);

// Unset fields are dropped rather than stored as undefined, since the daemon reads an absent field as the provider's
// default and a stored null would be a third, meaningless state.
const pruned = (next: ModelPin): ModelPin =>
    Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined && value !== ``)) as unknown as ModelPin;

const configure = (patch: Partial<ModelPin>): void => {
    if (pin !== undefined) {
        emit(`configure`, honoredPinKnobs(pruned({ ...pin, ...patch })));
    }
};

/* A pick answers and closes, like the composer; the controls below write through and stay open as entry settings. */
const pick = (entry: PickerEntry): void => {
    if (entry.only !== undefined) {
        emit(`pick`, { provider: entry.provider, model: entry.value });
        emit(`close`);
        return;
    }
    // A line's row keeps the entry on the line; a release's own takes it off.
    const latest = entry.latest === undefined ? undefined : true;
    const targetHarness = pin?.provider === entry.provider ? (pin.harness ?? `native`) : `native`;
    const next =
        pin?.provider === entry.provider && pin !== undefined
            ? { ...pin, model: entry.value, latest }
            : {
                  ...defaultPinRunSettings(entry.provider, targetHarness),
                  ...carryPinKnobs(pin, entry.provider, targetHarness),
                  provider: entry.provider,
                  model: entry.value,
                  latest,
              };
    emit(`pick`, honoredPinKnobs(pruned(next)));
    emit(`close`);
};

/* AN ACCOUNT ROW writes through and stays open, as the run settings do. "Any account" drops the named one. */
const selectAccount = (account: string | undefined): void => configure({ account });
// A vendor's key beside a sign-in (or back from one) is another provider for the same model: the entry is re-pointed
// there with the knobs that provider can run, on the account picked where one was.
const selectCredential = (target: TurnPick, account: string | undefined): void => {
    if (pin === undefined) {
        return;
    }
    emit(
        `configure`,
        honoredPinKnobs(
            pruned({
                ...defaultPinRunSettings(target.provider, `native`),
                ...carryPinKnobs(pin, target.provider, `native`),
                provider: target.provider,
                model: target.value,
                latest: pin.latest,
                account,
            }),
        ),
    );
};

// Excludes the entry being edited: re-picking the model an entry already holds must stay possible.
const unpickable = (entry: PickerEntry): boolean =>
    `${entry.provider}:${entry.value}` !== `${pin?.provider}:${pin?.model}` && taken.includes(`${entry.provider}:${entry.value}`);
</script>

<template>
    <ModelPicker
        lines
        :provider="provider"
        :model="model"
        :latest="shown?.latest === true"
        :unpickable="unpickable"
        :helper-jobs="helperJobs"
        :kinds="kinds"
        @pick="pick"
        @close="emit(`close`)"
    >
        <template #footer>
            <!-- The composer picker's own footer, so a reader can't tell whether this opened from a settings row or the composer. -->
            <PickerFooter v-if="footerVisible">
                <!-- The composer picker's account rows under their own header, so an entry is put on an account where it is
                     picked for a turn: the same rows, meters and warnings, with "Any account" leading. -->
                <template v-if="accountsShown && pin">
                    <PickerStatus :provider="provider" :harness="harness" :model="model" />
                    <PickerAccounts
                        any-account
                        :provider="provider"
                        :harness="harness"
                        :model="model"
                        :account="pin.account"
                        @select-account="selectAccount"
                        @select-any="selectAccount(undefined)"
                        @select-credential="selectCredential"
                    />
                </template>
                <!-- The composer picker's own toolbar, so a reader can't tell whether this opened from a settings row or the composer:
                     reasoning effort, then the harness with what it can't do and what its vendor says (shown even with one loop to
                     name, since a pin is a choice made for runs nobody is watching), then extended thinking and speed. -->
                <PickerRunSettings
                    v-if="knobs && (runSettingsShown || loopShown)"
                    :provider="provider"
                    :model="model"
                    :harness="harness"
                    :effort="pin?.effort"
                    :thinking="pin?.thinking"
                    :fast="pin?.fast"
                    @update="configure($event)"
                    @select-harness="configure({ harness: $event })"
                />
            </PickerFooter>
        </template>
    </ModelPicker>
</template>
