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
import { setUpAgainOnHome } from "../../../models/sandbox/finishOnHome";
import { startingFirst } from "../../../models/sandbox/live/justSetUp";
import { restartExpected } from "../../../models/sandbox/live/sandboxRestart";
import { type ConnectionNotice, connectionNotice, stalledBody } from "./connectionNotice";
import SandboxRecovery from "./SandboxRecovery.vue";
import GateRemoveLink from "./GateRemoveLink.vue";
import { useDiagnosisNotice, useRecoveryDue, useVisibleOutage } from "./useVisibleOutage";
import { useOutageDetails } from "../diagnosis/useOutageDetails";
import SandboxWait from "./wait/SandboxWait.vue";
import { useSandboxWait } from "./wait/sandboxWait";
import { bootLines, type WaitReading } from "./wait/waitReading";
import { bootSteps } from "../../../client/sandbox/useDaemonBoot";
import { stalledPaths } from "../../../app/perf/perf";
import { DEADLINE_MS } from "../../../client/sandbox/sandboxAuthFetch";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../lib/routes/links";
import { useHostedPlan } from "../../../models/hosted-plan/useHostedPlan";
import PlanDialog from "../../settings/hosted-plan/PlanDialog.vue";
import { nextRung, planLadder, rungOf } from "../../settings/hosted-plan/planLadder";
import PlanMoveSteps from "../../settings/hosted-plan/PlanMoveSteps.vue";
import { planMove } from "../../../models/hosted-plan/planMoves";
import LastLight from "../../../skins/LastLight.vue";

// Shown whenever the active sandbox isn't usable, from the first dial to the end of its boot. Two faces. While it is
// expected by itself, a scene with one title and one ring (wait/SandboxWait.vue), the same one through every stretch of
// the way, so nothing swaps under the reader. Once there is a cause to act on, a card in its own words with its action: a
// pure function of the classified failure (connectionNotice). Flips to the real views the moment the sandbox is ready.

const { ground = false, held = false } = defineProps<{
    /** Stands on the board's own wallpaper, dark while it waits and lit as it wakes: where the board comes next (SandboxGate.vue). */
    readonly ground?: boolean;
    /** Only the ground, for the moment a quick connect may yet make anything else unnecessary (switching/gateHold.ts). */
    readonly held?: boolean;
}>();

const t = useT();

const { active, connection, reachable, activeWakeRefused } = useSandbox();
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
        // Its setup is still waiting on it, or opened it moments ago, and it has not answered here yet: its quiet is a
        // connection on its way.
        justSetUp: !connection.value.everOnline && startingFirst(box?.id),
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
    const body = stalled ?? found.body;
    // Reconnecting, still reaching, waiting for it to reconnect: to a reader who has not been let in yet, all of them are
    // the opening they asked for.
    const opening = found.waiting && found.awaits === `answer` && body === undefined;
    const title = opening ? t(`sandbox.wait.opening`, { name: active.value?.name ?? `` }) : found.title;
    return { title, body, action: undefined, waiting: found.waiting, wait: found.wait, awaits: found.awaits };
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
// What the wait is made of, verbatim, behind its "Details": the boot's own steps once it has begun, else what was probed.
const probed = useOutageDetails(outage);
const details = computed(() => (connection.value.phase === `online` ? bootLines(bootSteps.value) : probed.value));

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

// The scene, for as long as this is a wait; a way back already due, or a machine changing plan, is the card's to show.
const reading = useSandboxWait(() => notice.value);
// Up and still here: what it opens on is being read (Home's own chat), so the ring stands closed under the same title.
const opened = computed<WaitReading | undefined>((before) => (reachable.value ? before : reading.value));
const scene = computed((): WaitReading | undefined => {
    if (recovering.value || moving.value !== undefined) {
        return undefined;
    }
    return reachable.value
        ? { title: opened.value?.title ?? notice.value.title, line: undefined, share: 1, late: false, waking: opened.value?.waking === true }
        : opened.value;
});
// How much of the canvas lies over the ground: none while only the ground shows (it is the board's own light, so a quick
// switch never flickers), nearly all of it over a sleeper, and less as it wakes.
const dim = computed(() => {
    if (held) {
        return 0;
    }
    return scene.value?.waking === true ? 0.78 - 0.68 * (scene.value.share ?? 0) : 0.5;
});

// Runs this sandbox's setup on Home, in its tile and page, rather than offering a blank create form: it has mostly
// connected before by the time it stands here, so the press asks for that by name.
const setupTo = computed(() => (active.value === undefined ? ADD_SANDBOX_HOME_PATH : setUpAgainOnHome(active.value.id)));
// Drops both credentials so re-establishing goes through a fresh Google proof with the account chooser.
const signIn = async (): Promise<void> => {
    clearCredential();
    invalidateSession();
    // Awaited, not fired and forgotten: the promise is what holds the button while the token is fetched.
    await getSessionToken();
};
</script>

<template>
    <!-- `data-sandbox-gate`: what a browser check reads to tell a gate from the page it stands in front of (_tools/e2e/compat). -->
    <div class="relative isolate flex h-full w-full flex-col" data-sandbox-gate>
        <div v-if="ground" class="gate-ground absolute inset-0 -z-10 bg-canvas" aria-hidden="true">
            <LastLight />
            <!-- From no veil at all: the lights go down on the page that was here, then come up with the ring. -->
            <div class="absolute inset-0 bg-canvas transition-opacity duration-700 ease-out starting:opacity-0!" :style="{ opacity: dim }"></div>
        </div>
        <div v-if="!held" class="flex min-h-0 flex-1 flex-col overflow-auto">
            <SandboxWait
                v-if="scene"
                :reading="scene"
                :image="active?.image ?? null"
                :name="active?.name ?? ``"
                :details="details"
                :chain="diagnosis?.chain ?? []"
                class="motion-safe:animate-[ui-fade-in_300ms_ease-out_both]"
            />
            <!-- The spinner follows what the notice says is still expected, not whether there's a button. -->
            <GateCard v-else icon="box" :title="notice.title" :spinner="notice.waiting">
                <div v-if="moving" class="flex flex-col gap-2 text-left" data-gate-plan-move>
                    <p class="text-sm font-medium text-content">
                        {{ t(`settings.plans.movingTitle`, { name: moving.machine.name, to: rungOf(planLadderNow, moving.move.tier).name }) }}
                    </p>
                    <PlanMoveSteps :move="moving.move" :from="moving.machine.tier" :comped="planState?.comped === true" :name="moving.machine.name" />
                </div>
                <p v-else-if="notice.body" class="text-sm text-muted">{{ notice.body }}</p>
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
                        <Button :as="RouterLink" :to="ADD_SANDBOX_HOME_PATH" :label="t(`sandbox.words.runOnMyComputer`)" tier="boring" />
                    </template>
                    <!-- A new sandbox, on Home: this one's machine is ours and keeps its files, so its own setup only waits on it. -->
                    <Button v-else-if="notice.action?.kind === `ownComputer`" :as="RouterLink" :to="ADD_SANDBOX_HOME_PATH" :label="notice.action.label" tier="accent" />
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
        </div>
    </div>
</template>
