<script setup lang="ts">
import { Button } from "@intentic/ui";
import GateCard from "./GateCard.vue";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { sellsPlans } from "../../../app/environments/nativeApp";
import { useSandboxSession } from "../../../client/session/sandboxSession";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useGoogleIdentity } from "../../../client/auth/useGoogleIdentity";
import { ADD_SANDBOX_HOME_PATH } from "../../../models/sandbox/addSandbox";
import { finishOnHome } from "../../../models/sandbox/finishOnHome";
import { justSetUp } from "../../../models/sandbox/live/justSetUp";
import { restartExpected } from "../../../models/sandbox/live/sandboxRestart";
import { type ConnectionNotice, connectionNotice, stalledBody } from "./connectionNotice";
import SandboxRecovery from "./SandboxRecovery.vue";
import GateRemoveLink from "./GateRemoveLink.vue";
import { useDiagnosisNotice, useRecoveryDue, useVisibleOutage } from "./useVisibleOutage";
import { useOutageDetails } from "../diagnosis/useOutageDetails";
import ProgressMeter from "../../../components/progress/ProgressMeter.vue";
import { stalledPaths } from "../../../app/perf/perf";
import { DEADLINE_MS } from "../../../client/sandbox/sandboxAuthFetch";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../lib/routes/links";
import { useHostedPlan } from "../../../models/hosted-plan/useHostedPlan";
import PlanDialog from "../../settings/hosted-plan/PlanDialog.vue";
import { nextRung, planLadder, rungOf } from "../../settings/hosted-plan/planLadder";
import PlanMoveSteps from "../../settings/hosted-plan/PlanMoveSteps.vue";
import { planMove } from "../../../models/hosted-plan/planMoves";

// Shown whenever the active sandbox's daemon isn't reachable. What it says is a pure function of the classified
// failure (connectionNotice), so setup, sign-in and account-mismatch causes each get their own words and action.
// Flips to the real views the moment the daemon answers.

const t = useT();

const { active, connection, activeWakeRefused } = useSandbox();
const { clearCredential } = useGoogleIdentity();
const { invalidateSession, getSessionToken } = useSandboxSession();

const outage = useVisibleOutage();
const outageMs = outage.elapsed;
// Why the platform refused the last wake, if it did: spent hours (the owner can buy the plan) or the owner's hosted
// lane switched off (nothing here can lift it).
const refusal = computed(() => activeWakeRefused.value?.kind);
// What is ESTABLISHED about this sandbox, apart from its connection: each of these is why the notice is allowed to
// name a cause rather than describe a silence.
const known = computed(() => {
    const box = active.value;
    return {
        sandboxName: box?.name,
        // A machine the platform started for this sandbox, which earns the gate the right to name a cause.
        hostedMachine: (box?.hosted ?? null) !== null,
        owner: box?.tier === `owner`,
        // The machine that deleted this sandbox's container reported it on the way out; nothing else can establish this.
        removed: (box?.removedAt ?? null) !== null,
        removedBy: box?.removedBy ?? null,
        // A machine picked its setup up: a missing address is one on its way for a while (connectionNotice.ts).
        claimed: (box?.setupCodeClaimedAt ?? null) !== null,
        // Its setup opened it moments ago and it has not answered here yet: its quiet is a connection on its way.
        justSetUp: !connection.value.everOnline && justSetUp(box?.id),
    };
});

// Survives the reload as well as the swap (sandboxRestart.ts keeps it in storage), which is what lets a tab opened
// mid-restart say why this sandbox is quiet instead of asking its reader to guess.
const restart = computed(() => restartExpected(active.value?.id)?.quiet);

// Only spans that reached the client's own deadline count, and only from this outage: slowness is not a stall, and a
// route that timed out before the sandbox went quiet explains nothing about why it is quiet now.
const stalledPath = computed(() => (connection.value.unavailableSince === undefined ? undefined : stalledPaths(DEADLINE_MS, outageMs.value)[0]));

// What the diagnosis of this silence established, in the gate's own shape. A route this browser watched run out its
// deadline says more about a busy sandbox than "busy" does, so it keeps its own sentence there.
const diagnosis = useDiagnosisNotice(outage);
const diagnosed = computed<ConnectionNotice | undefined>(() => {
    const found = diagnosis.value;
    if (found === undefined) {
        return undefined;
    }
    const stalled = found.chain.some((link) => link.id === `sandbox` && link.state === `working`) ? stalledBody(stalledPath.value) : undefined;
    return { title: found.title, body: stalled ?? found.body, action: undefined, waiting: found.waiting, wait: found.wait };
});

const notice = computed(() =>
    connectionNotice({
        ...known.value,
        restart: restart.value,
        failure: connection.value.failure,
        outageMs: outageMs.value,
        hoursSpent: refusal.value === `hours`,
        sellsPlans: sellsPlans(),
        suspended: refusal.value === `suspended`,
        stalledPath: stalledPath.value,
        diagnosed: diagnosed.value,
    }),
);

// A cause with a way back gets the ways that need nothing from the sandbox (SandboxRecovery); any other diagnosis still
// shows its chain there, so "it's busy" can be seen to be true.
const recovering = useRecoveryDue(outage, diagnosis);
const explained = computed(() => notice.value === diagnosed.value && (diagnosis.value?.chain.length ?? 0) > 0);
// What the sentence was made of, verbatim, behind the wait's "Technical details".
const details = useOutageDetails(outage);

// OUT OF HOURS, THE OWNER'S WAY ON IS A BIGGER PLAN, pressed here (2026-11-26): the change dialog on the next plan up,
// for this sandbox, rather than a link to a page about plans. Billing's door stays for a platform that does not list the
// machine among the account's plans.
const { state: planState, offered: planOffered } = useHostedPlan();
const planLadderNow = computed(() => planLadder(planState.value));
const planMachine = computed(() => planState.value?.hosted?.machines.find((row) => row.sandboxId === active.value?.id));
const nextPlan = computed(() =>
    planMachine.value === undefined || !planOffered.value ? undefined : nextRung(planLadderNow.value, planMachine.value.tier),
);
const planOpen = ref(false);
// A restart onto a bigger plan is why a cloud sandbox is unreachable for a few minutes: said here, step by step.
const moving = computed(() => {
    const machine = planMachine.value;
    const move = machine === undefined ? undefined : planMove(machine, Date.now());
    return move?.kind === `moving` && machine !== undefined ? { move, machine } : undefined;
});

// Finishes this sandbox's setup on Home, in its tile and page, rather than offering a blank create form.
const setupTo = computed(() => (active.value === undefined ? ADD_SANDBOX_HOME_PATH : finishOnHome(active.value.id)));
// Drops both credentials so re-establishing goes through a fresh Google proof with the account chooser.
const signIn = async (): Promise<void> => {
    clearCredential();
    invalidateSession();
    // Awaited, not fired and forgotten: the promise is what holds the button while the token is fetched.
    await getSessionToken();
};
</script>

<template>
    <!-- The spinner follows what the notice says is still expected, not whether there's a button. -->
    <GateCard icon="box" :title="notice.title" :spinner="notice.waiting">
        <div v-if="moving" class="flex flex-col gap-2 text-left" data-gate-plan-move>
            <p class="text-sm font-medium text-content">
                {{ t(`settings.plans.movingTitle`, { name: moving.machine.name, to: rungOf(planLadderNow, moving.move.tier).name }) }}
            </p>
            <PlanMoveSteps :move="moving.move" :from="moving.machine.tier" :comped="planState?.comped === true" :name="moving.machine.name" />
        </div>
        <p v-else class="text-sm text-muted">{{ notice.body }}</p>
        <ProgressMeter v-if="notice.waiting && notice.wait" :progress="notice.wait" :details="details" class="mt-3" />
        <template #actions>
            <Button v-if="notice.action?.kind === `setup`" :as="RouterLink" :to="setupTo" :label="notice.action.label" icon-pos="right" tier="accent">
                <template #icon><Icon name="arrow-right" /></template>
            </Button>
            <Button v-else-if="notice.action?.kind === `signin`" :label="notice.action.label" icon-pos="right" tier="accent" @click="signIn">
                <template #icon><Icon name="arrow-right" /></template>
            </Button>
            <!-- The plan and the free alternative, side by side; the free option must never read as lesser. -->
            <template v-else-if="notice.action?.kind === `billing`">
                <Button
                    v-if="nextPlan && active"
                    :label="t(`settings.plans.upgradeTo`, { name: nextPlan.name, price: nextPlan.priceUsd })"
                    tier="loud"
                    data-gate-upgrade
                    @click="planOpen = true"
                />
                <Button v-else :as="RouterLink" :to="here(page.account(`billing`))" :label="notice.action.label" icon-pos="right" tier="loud">
                    <template #icon><Icon name="arrow-right" /></template>
                </Button>
                <Button :as="RouterLink" :to="setupTo" :label="t(`sandbox.words.runOnMyComputer`)" tier="boring" />
            </template>
            <Button v-else-if="notice.action?.kind === `ownComputer`" :as="RouterLink" :to="setupTo" :label="notice.action.label" tier="accent" />
        </template>
        <PlanDialog v-if="nextPlan && active" v-model:open="planOpen" :sandbox-id="active.id" :initial="nextPlan.id" />
        <template v-if="recovering || explained" #below>
            <div class="flex flex-col gap-3 border-t border-line pt-4">
                <SandboxRecovery />
            </div>
        </template>
        <!-- Not while it is still expected back by itself: offering to remove a sandbox that is waking reads as "it broke". -->
        <template v-if="!notice.waiting" #foot><GateRemoveLink /></template>
    </GateCard>
</template>
