<!-- THE ADD SANDBOX FORM: a name and where it runs, one press (useAddSandbox.ts). Drawn by the phone's dialog
     (AddSandboxDialog.vue) and by Home's new sandbox dialog (features/home/newSandbox/NewSandboxDialog.vue); each puts its
     own buttons in the slot or its footer. Enter in the name field submits, through `submit` rather than straight to the run, so each place
     takes the press its own way. "More ways" folds the two that are not one press (a command to run on a server, an
     address a sandbox already answers on) under the picks, in the same form: there is no other page to go to for them.
     SCANNED, NOT READ (2026-12-09, the owner: "too much text instead of icons/visuals"): no lead sentence under the
     title, each answer a face or a mark, a tag where one sets it apart, and a line of a few words.
     AN ACCOUNT'S FIRST SANDBOX IS ASKED ONE THING (2026-12-21): where it runs. Its name, who handles the code and how
     careful agents are each have a default a newcomer has no reason to change and settings that change it later, so they
     fold under one line, one press away. From the second on they are asked, since by then they mean something. -->
<script setup lang="ts">
import { CHOICE_MARK, Notice, SandboxLogo, ToggleSwitch, ui } from "@intentic/ui";
import { SANDBOX_NAME_MAX } from "@intentic/constants";
import { formatList } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useId } from "vue";
import { RouterLink } from "vue-router";
import ModeChoice from "../../../parts/sandbox/ModeChoice.vue";
import PostureChoice from "../../../parts/sandbox/PostureChoice.vue";
import { sellsPlans } from "../../../app/environments/nativeApp";
import SetupNeedsGoogle from "../SetupNeedsGoogle.vue";
import { here, page } from "../../../lib/routes/links";
import { sandboxLanding } from "../../../lib/routes/firstScreens";
import AddSandboxAttach from "./AddSandboxAttach.vue";
import AddSandboxWays from "./AddSandboxWays.vue";
import { HERE } from "../flow/useSetupOnMachine";
import { ATTACH, HOSTED } from "./useAddSandbox";
import PlanChoice from "../../settings/hosted-plan/PlanChoice.vue";
import type { AddSandboxHere } from "./useAddSandboxHere";

const { add } = defineProps<{ add: AddSandboxHere[`add`] }>();
// The press, as each place takes it: the phone's dialog creates, Home's also puts up the new sandbox's tile first.
const emit = defineEmits<{ submit: [] }>();

const t = useT();
const { name, problem, pick, options, moreOptions, hostedProblem, hostedHeldBy, loaded, busy, error, attach, mode, posture, plan, first, assistant } = add;
// Unfolded for good once asked for, or where the name needs fixing before anything can be made.
const answersAsked = ref(false);
const answersShown = computed(() => !first.value || answersAsked.value || problem.value !== undefined);
// The plan a machine of ours is made on, asked once the cloud is the pick and the platform sells one (useAddPlan.ts).
const planShown = computed(() => pick.value === HOSTED && plan.sold.value);
const planId = useId();
const nothingOffered = computed(() => loaded.value && options.value.length === 0);
const morePicked = computed(() => moreOptions.value.some((option) => option.value === pick.value));
// Open by itself where nothing starts in one press, or where one of its ways is already the pick.
const moreAsked = ref(false);
const moreShown = computed(() => moreAsked.value || morePicked.value || (nothingOffered.value && hostedProblem.value !== `google`));
// The machine of ours the reader cannot have right now, and why; a Google sign-in is a way on, said with its presses.
const hereOffered = computed(() => options.value.some((option) => option.value === HERE));
const chooseHere = async (): Promise<void> => {
    pick.value = HERE;
};
const hostedProblemLine = computed(() => {
    switch (hostedProblem.value) {
        case `occupied`:
            return hostedHeldBy.value === undefined ? t(`setup.addSandbox.hostedOccupied`) : t(`setup.addSandbox.hostedOccupiedBy`, { name: hostedHeldBy.value.name });
        case `full`:
            return t(`setup.setup.outMachinesRightNow`);
        case `restricted`:
            return t(`setup.setup.notAvailableToAccount`);
        default:
            return ``;
    }
});
const runsOnId = useId();
const modeId = useId();
const postureId = useId();
// The name it was given is a suggestion: the first focus selects it, so typing replaces it and a press keeps it.
let suggested = true;
const takeSuggestion = (event: FocusEvent): void => {
    if (suggested && event.target instanceof HTMLInputElement) {
        suggested = false;
        event.target.select();
    }
};
// What the press does under "More ways", said before it is pressed.
const notice = computed(() => (pick.value === ATTACH ? attach.notice.value : error.value));
</script>

<template>
    <form class="flex flex-col gap-4" data-add-sandbox @submit.prevent="emit(`submit`)">
        <p v-if="assistant.livesHere" class="text-sm text-muted" data-add-sandbox-lives>
            {{ t(`home.offer.livesInNew`, { names: formatList(assistant.others.value.map((box) => box.name)) }) }}
        </p>
        <label v-if="answersShown" class="ui-field">
            <span class="ui-field-label">{{ t(`shared.name`) }}</span>
            <input
                v-model="name"
                :autofocus="!first"
                :maxlength="SANDBOX_NAME_MAX"
                :class="[ui.input(), problem ? `ui-field-error-box` : ``]"
                data-add-sandbox-name
                @focus="takeSuggestion"
            />
            <span v-if="problem" class="ui-field-error">
                <Icon name="exclamation-triangle" class="text-2xs" />
                {{ problem }}
            </span>
        </label>

        <!-- WHO HANDLES THE CODE: how the sandbox runs, asked of the one making it (ModeChoice.vue), never of an address
             that already answers, which runs as it already does. -->
        <div v-if="answersShown && pick !== ATTACH" class="flex flex-col gap-1.5" data-add-sandbox-mode>
            <span :id="modeId" class="ui-field-label">{{ t(`sandbox.mode.question`) }}</span>
            <fieldset :disabled="busy" class="min-w-0">
                <ModeChoice v-model="mode" :labelled-by="modeId" />
            </fieldset>
        </div>

        <!-- HOW CAREFUL: the guardrails' posture (PostureChoice.vue), the sandbox's second answer, asked beside the first so
             one press makes a sandbox that already runs the way its maker means. Comfort is picked, and tagged as the
             recommended answer. Not asked of an address that already answers, which keeps its own. -->
        <div v-if="answersShown && pick !== ATTACH" class="flex flex-col gap-1.5" data-add-sandbox-posture>
            <span :id="postureId" class="ui-field-label">{{ t(`sandbox.guardrails.posture.question`) }}</span>
            <fieldset :disabled="busy" class="min-w-0">
                <PostureChoice v-model="posture" :labelled-by="postureId" />
            </fieldset>
        </div>

        <!-- WHERE IT RUNS: one list of rows, each saying what the place is; "More ways" folds the two that are not one press
             under the same list, so the pick is one choice whichever row it lands on. -->
        <div class="flex flex-col gap-1.5">
            <span :id="runsOnId" class="ui-field-label">{{ t(`setup.setupOnMachine.runsOn`) }}</span>
            <p v-if="!loaded" class="flex items-center gap-2 py-2 text-xs text-muted">
                <Icon name="spinner" spin class="text-xs" />
                {{ t(`setup.addSandbox.lookingForMachines`) }}
            </p>
            <template v-else>
                <!-- The free machine needs a Google sign-in on this account: the ways on, first, in place of its pick. -->
                <SetupNeedsGoogle v-if="hostedProblem === `google`" class="pb-2" :choose-mine="hereOffered ? chooseHere : undefined" />
                <p v-else-if="nothingOffered" class="text-xs text-muted">{{ t(`setup.addSandbox.noneConnected`) }}</p>
                <fieldset :disabled="busy" class="min-w-0">
                    <AddSandboxWays v-model="pick" :options="options" :more="moreShown ? moreOptions : undefined" :labelled-by="runsOnId">
                        <template #fold>
                            <button
                                type="button"
                                class="ui-row-select flex items-center gap-1.5 self-start rounded-lg px-2.5 py-1.5 text-xs text-muted hover:text-content"
                                data-add-sandbox-more
                                @click="moreAsked = true"
                            >
                                {{ t(`setup.addSandbox.moreWays`) }}
                                <Icon name="chevron-down" class="text-2xs" />
                            </button>
                        </template>
                    </AddSandboxWays>
                </fieldset>
                <p v-if="hostedProblem !== undefined && hostedProblem !== `google`" class="text-xs text-muted" data-add-sandbox-hosted-problem>
                    {{ hostedProblemLine }}
                    <RouterLink
                        v-if="hostedHeldBy !== undefined"
                        :to="sandboxLanding(hostedHeldBy.id, { isGuest: false, homeOnly: false })"
                        :class="ui.textButton({ size: `xs` })"
                        data-add-sandbox-open-cloud
                        >{{ t(`setup.addSandbox.openCloud`, { name: hostedHeldBy.name }) }}</RouterLink
                    >
                    <RouterLink v-if="hostedProblem === `occupied` && sellsPlans()" :to="here(page.account(`billing`))" :class="ui.textButton({ size: `xs` })">{{
                        t(`setup.setup.buyMachine`)
                    }}</RouterLink>
                </p>
            </template>
        </div>

        <!-- THE PLAN IT IS MADE ON, for a machine of ours: Free, or a paid plan with its price, and what the press pays. -->
        <div v-if="planShown" class="flex flex-col gap-1.5" data-add-sandbox-plan>
            <span :id="planId" class="ui-field-label">{{ t(`settings.plans.newSandbox.label`) }}</span>
            <fieldset :disabled="busy" class="min-w-0">
                <PlanChoice v-model="plan.tier.value" :rungs="plan.rungs.value" :refused="plan.refused.value" :labelled-by="planId" compact />
            </fieldset>
            <p v-if="plan.offer.value?.price" class="text-xs text-muted">{{ plan.offer.value.price }}</p>
        </div>

        <AddSandboxAttach v-if="pick === ATTACH" :attach="attach" @submit="emit(`submit`)" />

        <button
            v-if="!answersShown"
            type="button"
            class="ui-row-select -ml-2.5 flex items-center gap-1.5 self-start rounded-lg px-2.5 py-1.5 text-xs text-muted hover:text-content"
            data-add-sandbox-answers
            @click="answersAsked = true"
        >
            {{ t(`setup.addSandbox.moreAnswers`) }}
            <Icon name="chevron-down" class="text-2xs" />
        </button>

        <!-- THE PERSON'S ASSISTANT, where they have one: a new sandbox of theirs is connected to it unless they say not to. -->
        <label v-if="assistant.home.value" class="flex items-center gap-3" data-add-sandbox-assistant>
            <SandboxLogo :size="CHOICE_MARK" :image="assistant.home.value.image" :name="assistant.home.value.name" class="shrink-0" />
            <span class="flex min-w-0 flex-1 flex-col">
                <span class="text-sm font-medium text-content">{{ t(`home.offer.connectNew`) }}</span>
                <span class="truncate text-xs text-muted">{{ t(`home.offer.livesInOne`, { name: assistant.home.value.name }) }}</span>
            </span>
            <ToggleSwitch v-model="assistant.connect.value" class="ui-switch-sm" :disabled="busy" />
        </label>

        <Notice v-if="notice" :of="notice" />
        <button type="submit" class="hidden" tabindex="-1" aria-hidden="true"></button>
        <slot />
    </form>
</template>
